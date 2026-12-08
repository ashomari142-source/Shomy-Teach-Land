/**
 * 𝚂𝚑𝚘𝚖𝚢 𝚃𝚎𝚊𝚌𝚑 𝙻𝚊𝚗𝚍 - A WhatsApp Bot
 * CUSTOM PAIRING - Uses Custom 8-digit code (SHOMYONE)
 * MODERNISED CONSOLE UI & GITHUB IMAGE CONNECTION
 * 
 * VERSION: 4.5 - POWER CORE EDITION
 * - Session persistence (haifutiki bila ruhusa)
 * - Auto-recovery yenye akili
 * - Memory-safe & lightweight
 * - Modern console UI (kama Mickey Glitch)
 * - Duplicate message protection
 * - Smart reconnect na exponential backoff
 * - Graceful shutdown
 */

require("dotenv").config();
require("./settings");

const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const pino = require("pino");
const readline = require("readline");

const { handleMessages, handleGroupParticipantUpdate, handleStatus } = require("./main");
const { handleAnticall } = require("./commands/anticall");
const { getButtonId, isButtonResponse, autoDetectButtonCommand, isCommandId } = require("./lib/buttonLoader");
const store = require("./lib/lightweight_store");
const settings = require("./settings");
const MickeyHelper = require("./lib/Mickey");
const SessionManager = require("./lib/sessionManager");
const CredentialsManager = require("./lib/credentialsManager");

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// ────────────────────────────────────────────────
// TELEGRAM (OPTIONAL)
// ────────────────────────────────────────────────
let startTelegramBot = null;
try {
    const telegramModule = require("./telegram-bot");
    startTelegramBot = telegramModule.startTelegramBot;
} catch (err) { /* silent */ }

// ────────────────────────────────────────────────
// LOGGER + CONSOLE FILTER (from Mickey Glitch)
// ────────────────────────────────────────────────
const pinoLogger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'warn' });
const originalConsoleLog = console.log.bind(console);
const sensitiveSessionLogPattern = /closing (?:open )?session|sessionentry\s*\{/i;
const isSensitiveSessionDiagnostic = (args) =>
    args.some(value =>
        (typeof value === 'string' && sensitiveSessionLogPattern.test(value)) ||
        (value && typeof value === 'object' && value.registrationId !== undefined && value.currentRatchet && value._chains)
    );

for (const method of ['info', 'warn', 'error', 'debug', 'dir']) {
    const original = console[method].bind(console);
    console[method] = (...args) => {
        if (isSensitiveSessionDiagnostic(args)) return;
        original(...args);
    };
}

const consoleTimestamp = () => chalk.hex('#6E7681')(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date())
);
console.log = (...args) => {
    if (isSensitiveSessionDiagnostic(args)) return;
    originalConsoleLog(chalk.hex('#00D4FF')(' ●'), consoleTimestamp(), ...args);
};

// ────────────────────────────────────────────────
// GLOBAL SETTINGS
// ────────────────────────────────────────────────
const _botName = settings.botName || settings.botname || "𝚂𝚑𝚘𝚖𝚢 𝚃𝚎𝚊𝚌𝚑 𝙻𝚊𝚗𝚍 ™";
global.botname = _botName;
global.botName = _botName;
global.themeemoji = '•';

// ────────────────────────────────────────────────
// PATHS
// ────────────────────────────────────────────────
const SESSION_DIR = path.resolve(process.cwd(), 'session');
const TEMP_DIR = path.resolve(process.cwd(), 'tmp');
const CACHE_DIR = path.resolve(process.cwd(), 'cache');
const MEDIA_DIR = path.resolve(process.cwd(), 'media');
const SESSION_BACKUP_DIR = path.resolve(process.cwd(), 'session_backup');
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const TEMP_FILE_AGE_MS = 60 * 60 * 1000;

function ensureDirectories() {
    [SESSION_DIR, TEMP_DIR, CACHE_DIR, MEDIA_DIR, SESSION_BACKUP_DIR].forEach(dir => {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    });
}

function autoClean() {
    try {
        let cleaned = 0;
        [TEMP_DIR, CACHE_DIR, MEDIA_DIR].forEach(dir => {
            if (!fs.existsSync(dir)) return;
            fs.readdirSync(dir).forEach(file => {
                const filePath = path.join(dir, file);
                try {
                    const stats = fs.statSync(filePath);
                    if (Date.now() - stats.mtimeMs > TEMP_FILE_AGE_MS) {
                        if (stats.isDirectory()) fs.rmSync(filePath, { recursive: true, force: true });
                        else fs.unlinkSync(filePath);
                        cleaned++;
                    }
                } catch (_) {}
            });
        });
        if (cleaned > 0) {
            console.log(chalk.cyan(`▓▒░ [CLEANER] auto-purged ${cleaned} temporary files.`));
        }
    } catch (_) {}
}

// ────────────────────────────────────────────────
// SESSION MANAGEMENT
// ────────────────────────────────────────────────
const sessionManager = new SessionManager();
const credsManager = new CredentialsManager();

function backupSession() {
    try {
        if (!fs.existsSync(SESSION_DIR)) return false;
        fs.mkdirSync(SESSION_BACKUP_DIR, { recursive: true });
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = path.join(SESSION_BACKUP_DIR, `session_${timestamp}`);
        fs.cpSync(SESSION_DIR, backupPath, { recursive: true, force: true });

        const backups = fs.readdirSync(SESSION_BACKUP_DIR)
            .filter(f => f.startsWith('session_'))
            .sort()
            .reverse();
        if (backups.length > 5) {
            backups.slice(5).forEach(b => fs.rmSync(path.join(SESSION_BACKUP_DIR, b), { recursive: true, force: true }));
        }
        console.log(chalk.dim(`  [BACKUP] Session backed up: ${backupPath}`));
        return true;
    } catch (err) {
        console.log(chalk.dim(`  [BACKUP] Failed: ${err.message}`));
        return false;
    }
}

function clearSession(force = false) {
    try {
        if (!fs.existsSync(SESSION_DIR)) { ensureDirectories(); return true; }
        const autoClearEnabled = process.env.ENABLE_AUTO_CLEAR_SESSION === 'true';
        if (!force && !autoClearEnabled) {
            UI.info('🛡️ Session clearing DISABLED by default');
            UI.info('📌 Manual clear: node index.js --clear-session');
            return false;
        }
        UI.warning('Creating backup before clearing...');
        backupSession();
        fs.rmSync(SESSION_DIR, { recursive: true, force: true });
        UI.success('Session wiped successfully!');
        ensureDirectories();
        return true;
    } catch (err) {
        UI.error(`Failed to clear session: ${err.message}`);
        return false;
    }
}

async function validateSession() {
    try {
        if (!fs.existsSync(SESSION_DIR)) { ensureDirectories(); return true; }
        const credsPath = path.join(SESSION_DIR, 'creds.json');
        if (!fs.existsSync(credsPath)) return true;
        try {
            const credsData = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
            if (!credsData.creds?.registered) {
                UI.warning('⚠️ Session may be invalid, but PRESERVING it.');
                return true;
            }
            UI.success('✅ Session validated');
        } catch (e) {
            UI.warning('⚠️ Corrupted creds, but PRESERVING session.');
        }
        return true;
    } catch (err) {
        UI.error(`Session validation error: ${err.message}`);
        return true;
    }
}

// ────────────────────────────────────────────────
// UI COMPONENTS (Modernized from Mickey Glitch)
// ────────────────────────────────────────────────
const UI = {
    success: (text) => console.log(chalk.bgGreenBright.black.bold(' SUCCESS ') + chalk.greenBright(' ✔ ') + chalk.white(text)),
    error: (text) => console.log(chalk.bgRedBright.black.bold(' ERROR ') + chalk.redBright(' ✖ ') + chalk.white(text)),
    warning: (text) => console.log(chalk.bgYellowBright.black.bold(' WARNING ') + chalk.yellowBright(' ▲ ') + chalk.white(text)),
    info: (text) => console.log(chalk.bgBlueBright.black.bold(' INFO ') + chalk.cyanBright(' ◆ ') + chalk.hex('#C9D1D9')(text)),
    dim: (text) => console.log(chalk.dim(`  ${text}`)),
    divider: () => console.log(chalk.hex('#30363D')(' ─'.repeat(54))),
    banner: () => {
        console.clear();
        console.log(chalk.cyan.bold(`
   __  ____      _             ____ _ _ _ _     
  /  |/  (_)____/ /_____  __  / __/ /_  / __/ /_ v4.5
 / /|_/ / / __/  '_/ __ \\/ / / / _// / / / /_/ __ /
/_/  /_/_/\\__/_/\\_\\\\____/\\_ / /_/ /_/_/_/\\__/_/ /_/
                        /___/
        `));
        console.log(chalk.hex('#FF4FD8')(' SESSION ') + chalk.hex('#00D4FF').bold('PERSISTENCE') + chalk.hex('#6E7681')(' • POWER CORE v4.5 • LIVE') + '\n');
        console.log(chalk.green('  🛡️  Session Auto-Clear: ') + (process.env.ENABLE_AUTO_CLEAR_SESSION === 'true' ? chalk.red('ENABLED') : chalk.green('DISABLED ✓')));
    },
    formatUptime: (seconds) => {
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        const secs = seconds % 60;
        return `${hours}h ${minutes}m ${secs}s`;
    }
};

// ────────────────────────────────────────────────
// READLINE
// ────────────────────────────────────────────────
let rl = null;
let isPairing = false;
let pairingAttempts = 0;

function createReadline() {
    if (rl) { try { rl.close(); } catch (_) {} rl = null; }
    rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return rl;
}

async function askPhoneNumber() {
    return new Promise((resolve) => {
        const rli = createReadline();
        console.log('\n' + chalk.cyan.bold('┌────────────────────────────────────────────────────────┐'));
        console.log(chalk.cyan.bold('│') + chalk.bgCyan.black.bold(' 📱 WHATSAPP PAIRING INTERFACE ') + chalk.cyan.bold('│'));
        console.log(chalk.cyan.bold('└────────────────────────────────────────────────────────┘'));
        console.log(chalk.dim(' Ingiza namba ya simu ya WhatsApp (Mfano: 255612130873)\n'));
        rli.question(chalk.cyan.bold(' ⚡ Namba yako ➜ '), (answer) => {
            let num = answer.trim().replace(/[^0-9]/g, '');
            if (!num.startsWith("255")) num = "255" + num;
            UI.success(`Namba imethibitishwa: ${num}`);
            try { rli.close(); } catch (_) {}
            if (rl === rli) rl = null;
            resolve(num);
        });
    });
}

// Initialize store
try { store.readFromFile(); } catch (_) {}
setInterval(() => {
    if (typeof store.writeToFile === 'function') {
        Promise.resolve(store.writeToFile()).catch(err => {
            console.error('[Store] Persistence failed:', err?.stack || err);
        });
    }
}, settings.storeWriteInterval || 10000);

setInterval(autoClean, CLEANUP_INTERVAL_MS);

// ────────────────────────────────────────────────
// ERROR RECOVERY SYSTEM
// ────────────────────────────────────────────────
class ErrorRecovery {
    constructor() {
        this.errorLogs = [];
        this.maxLogs = 50;
        this.criticalErrors = 0;
        this.lastErrorTime = 0;
    }

    logError(error, context = '') {
        const timestamp = new Date().toISOString();
        const entry = {
            timestamp,
            message: error.message || String(error),
            stack: error.stack,
            context
        };
        this.errorLogs.push(entry);
        if (this.errorLogs.length > this.maxLogs) this.errorLogs.shift();
        if (this.isCriticalError(error)) {
            this.criticalErrors++;
            this.lastErrorTime = Date.now();
        }
        try {
            const logPath = path.join(process.cwd(), 'error_logs.json');
            const existing = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : [];
            existing.push(entry);
            if (existing.length > 100) existing.shift();
            fs.writeFileSync(logPath, JSON.stringify(existing, null, 2));
        } catch (_) {}
    }

    isCriticalError(error) {
        const msg = error.message || String(error);
        return ['FATAL', 'CRITICAL', 'MANDATORY', 'REQUIRED'].some(k => msg.includes(k));
    }

    shouldAutoFix(error) {
        const msg = (error.message || String(error)).toLowerCase();
        return ['econnreset', 'etimedout', 'socket', 'decrypt', 'session', 'auth',
                'timeout', 'connection', 'network', 'ssl', 'no session'].some(k => msg.includes(k));
    }

    getStats() {
        return {
            totalErrors: this.errorLogs.length,
            criticalErrors: this.criticalErrors,
            lastErrorTime: this.lastErrorTime
        };
    }

    reset() {
        this.criticalErrors = 0;
        this.errorLogs = [];
    }
}

const errorRecovery = new ErrorRecovery();

// ────────────────────────────────────────────────
// BOT STATE
// ────────────────────────────────────────────────
let whatsappBot = null;
let isWhatsAppRunning = false;
let isStartingBot = false;
let reconnectAttempts = 0;
let reconnectTimer = null;
let startupCleanupDone = false;
let inboundUpdateCount = 0;
let ignoredUpsertCount = 0;
let lastInboundAt = 0;
let lastInboundType = 'none';
let botStartTime = Date.now();
let credentialSavePromise = Promise.resolve();

// Duplicate message protection
const processedMessageIds = new Map();
const MAX_PROCESSED_MESSAGE_IDS = 10000;
const PROCESSED_MESSAGE_TTL_MS = 6 * 60 * 60 * 1000;

function isDuplicateMessage(message) {
    const jid = message?.key?.remoteJid;
    const id = message?.key?.id;
    if (typeof jid !== 'string' || typeof id !== 'string' || !id) return false;
    const now = Date.now();
    if (processedMessageIds.has(id)) return true;
    if (processedMessageIds.size >= MAX_PROCESSED_MESSAGE_IDS) {
        for (const [k, t] of processedMessageIds) {
            if (now - t > PROCESSED_MESSAGE_TTL_MS) processedMessageIds.delete(k);
        }
        while (processedMessageIds.size >= MAX_PROCESSED_MESSAGE_IDS) {
            processedMessageIds.delete(processedMessageIds.keys().next().value);
        }
    }
    processedMessageIds.set(id, now);
    return false;
}

// ────────────────────────────────────────────────
// BAILEYS LOADER
// ────────────────────────────────────────────────
const { 
    default: makeWASocket, 
    useMultiFileAuthState, 
    DisconnectReason, 
    fetchLatestBaileysVersion, 
    makeCacheableSignalKeyStore 
} = require("@whiskeysockets/baileys");

// ────────────────────────────────────────────────
// SOCKET CLEANUP
// ────────────────────────────────────────────────
async function cleanupPreviousSocket() {
    if (!whatsappBot) return;
    const prevBot = whatsappBot;
    whatsappBot = null;
    try {
        if (prevBot.ev && typeof prevBot.ev.removeAllListeners === 'function') {
            prevBot.ev.removeAllListeners();
        }
    } catch (_) {}
    try {
        if (typeof prevBot.end === 'function') {
            await Promise.resolve(prevBot.end()).catch(() => {});
        } else if (prevBot.ws && typeof prevBot.ws.close === 'function') {
            prevBot.ws.close();
        }
    } catch (_) {}
}

function scheduleReconnect(delayMs, reasonText) {
    if (reconnectTimer) return;
    if (reasonText) console.log(reasonText);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void startBot();
    }, delayMs);
    reconnectTimer.unref?.();
}

// ────────────────────────────────────────────────
// MESSAGE HANDLER (with / and ! → . conversion)
// ────────────────────────────────────────────────
async function handleCommand(sock, message) {
    const content = message?.message;
    if (!content || typeof content !== 'object') return;

    for (const [type, field] of [
        ['conversation', 'conversation'],
        ['extendedTextMessage', 'text'],
        ['imageMessage', 'caption'],
        ['videoMessage', 'caption']
    ]) {
        const text = content[type]?.[field] ?? (type === 'conversation' ? content.conversation : undefined);
        if (typeof text !== 'string') continue;
        if (/^\s*[!/]/.test(text)) {
            const replacement = text.replace(/^(\s*)[!/]/, '$1.');
            if (type === 'conversation') content.conversation = replacement;
            else content[type][field] = replacement;
        }
    }
    await handleMessages(sock, { type: 'notify', messages: [message] }, true);
}

// ────────────────────────────────────────────────
// MAIN BOT FUNCTION
// ────────────────────────────────────────────────
async function startBot() {
    if (isStartingBot) return whatsappBot;
    isStartingBot = true;

    try {
        isWhatsAppRunning = false;
        await cleanupPreviousSocket();
        ensureDirectories();

        if (!startupCleanupDone) {
            autoClean();
            startupCleanupDone = true;
        }

        // Manual clear flag
        if (process.argv.includes('--clear-session') || process.argv.includes('-c')) {
            UI.warning('Manual session clear requested');
            const confirmed = await new Promise((resolve) => {
                const rli = createReadline();
                rli.question(chalk.yellow('  Type "CONFIRM" to clear session: '), (answer) => {
                    resolve(answer.trim() === 'CONFIRM');
                    rli.close();
                });
            });
            if (confirmed) {
                clearSession(true);
                UI.success('Session cleared. Restarting...');
                process.exit(0);
            } else {
                UI.info('Session clear cancelled.');
            }
        }

        await validateSession();
        UI.banner();

        const { version } = await fetchLatestBaileysVersion();
        console.log(chalk.cyan('  » Core Engine :'), chalk.green(`Baileys v${version.join('.')}`));

        const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
        const hasSession = state.creds?.registered === true;

        console.log(chalk.bgHex('#161B22').hex('#7D5FFF').bold(' AUTH ') +
            chalk.hex('#7D5FFF')(' Security') + ' ' +
            (hasSession ? chalk.greenBright('Session Loaded ✓') : chalk.yellowBright('Waiting for authentication')));

        const sock = makeWASocket({
            version,
            logger: pinoLogger,
            printQRInTerminal: false,
            browser: ["Ubuntu", "Chrome", "120.0.0.0"],
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }).child({ level: 'silent' }))
            },
            markOnlineOnConnect: true,
            syncFullHistory: false,
            generateHighQualityLinkPreview: true,
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 60000,
            keepAliveIntervalMs: 30000,
            patchMessageBeforeSending: (message) => {
                const requiresPatch = !!(message.buttonsMessage || message.templateMessage || message.listMessage);
                if (requiresPatch) {
                    message = {
                        viewOnceMessage: {
                            message: {
                                messageContextInfo: {
                                    deviceListMetadataVersion: 2,
                                    deviceListMetadata: {},
                                },
                                ...message,
                            },
                        },
                    };
                }
                return message;
            },
            getMessage: async (key) => {
                if (!key || !key.id) return undefined;
                const jid = key.remoteJid || key.participant || key.sender || '';
                const msg = await store.loadMessage(jid, key.id);
                return msg?.message || undefined;
            }
        });

        whatsappBot = sock;
        const ev = sock.ev;

        // Credential save with promise chain
        ev.on("creds.update", () => {
            credentialSavePromise = credentialSavePromise
                .catch(() => {})
                .then(() => saveCreds())
                .catch(err => console.error('[Auth] Failed to persist creds:', err?.stack || err));
        });

        if (typeof store.bind === 'function') {
            try { store.bind(ev); } catch (e) { UI.warning(`Store bind skipped: ${e.message}`); }
        }

        // ────────────────────────────────────────
        // MESSAGES
        // ────────────────────────────────────────
        ev.on("messages.upsert", async (chatUpdate) => {
            try {
                const messages = Array.isArray(chatUpdate?.messages) ? chatUpdate.messages : [];
                inboundUpdateCount += messages.length;
                if (messages.length) {
                    lastInboundAt = Date.now();
                    lastInboundType = chatUpdate?.type || 'unknown';
                }
                if (chatUpdate?.type !== 'notify') {
                    ignoredUpsertCount += messages.length;
                    return;
                }

                for (const message of messages) {
                    const jid = message?.key?.remoteJid;
                    const messageId = message?.key?.id || 'unknown';
                    if (!message?.message || typeof jid !== 'string') continue;

                    if (jid === 'status@broadcast') {
                        if (handleStatus) {
                            try { await handleStatus(sock, chatUpdate); } catch (err) {
                                console.error('[Status Handler]', err?.stack || err);
                            }
                        }
                        continue;
                    }

                    if (isDuplicateMessage(message)) continue;

                    try {
                        if (isButtonResponse && isButtonResponse(message)) {
                            const buttonId = getButtonId && getButtonId(message);
                            if (buttonId && isCommandId && isCommandId(buttonId)) {
                                const command = autoDetectButtonCommand && autoDetectButtonCommand(message);
                                if (command) {
                                    message.message.conversation = command;
                                    message.message.extendedTextMessage = null;
                                }
                            }
                        }
                        await handleCommand(sock, message);
                    } catch (err) {
                        errorRecovery.logError(err, 'message.handler');
                        console.error(`[Message] Failed (jid=${jid}, id=${messageId}):`, err?.stack || err);
                    }
                }
            } catch (err) {
                errorRecovery.logError(err, 'messages.upsert');
                console.error('[Upsert Error]', err?.stack || err);
            }
        });

        // ────────────────────────────────────────
        // CALLS
        // ────────────────────────────────────────
        ev.on("call", async (callData) => {
            try {
                if (handleAnticall) await handleAnticall(sock, { call: callData });
            } catch (err) {
                errorRecovery.logError(err, 'call');
                console.error('[Call Handler]', err?.stack || err);
            }
        });

        // ────────────────────────────────────────
        // GROUP PARTICIPANTS
        // ────────────────────────────────────────
        ev.on("group-participants.update", async (update) => {
            try {
                if (handleGroupParticipantUpdate) await handleGroupParticipantUpdate(sock, update);
            } catch (err) {
                errorRecovery.logError(err, 'group.update');
                console.error('[Group Update]', err?.stack || err);
            }
        });

        // ────────────────────────────────────────
        // ERROR EVENT
        // ────────────────────────────────────────
        ev.on("error", (err) => {
            const msg = err?.message || String(err);
            if (msg.includes('decrypt') || msg.includes('no session') || msg.includes('No session')) {
                console.warn('[Session] Recoverable error:', msg);
            } else {
                errorRecovery.logError(err, 'socket.error');
                console.error('[Socket] Error:', err?.stack || err);
            }
        });

        // ────────────────────────────────────────
        // CONNECTION
        // ────────────────────────────────────────
        ev.on("connection.update", async (update) => {
            const { connection, lastDisconnect, qr } = update;

            if (qr) UI.info('[QR] QR received; suppressed to protect auth.');

            if (connection === 'connecting') UI.info('[Connection] Connecting to WhatsApp...');

            if (connection === "open") {
                isWhatsAppRunning = true;
                reconnectAttempts = 0;
                isPairing = false;
                pairingAttempts = 0;
                errorRecovery.reset();
                botStartTime = Date.now();

                sessionManager.recordHealthCheck('healthy');

                console.log('\n' + chalk.bgGreenBright.black.bold(' CORE ONLINE ') +
                    chalk.greenBright(' System synchronized with WhatsApp.\n'));

                const ramUsage = (process.memoryUsage().rss / 1024 / 1024).toFixed(2);
                const uptime = Math.floor((Date.now() - botStartTime) / 1000);

                console.log(chalk.bgHex('#161B22').hex('#00D4FF').bold(' BOT METRICS '));
                console.log(chalk.hex('#30363D')(' ├─ ') + chalk.hex('#C9D1D9')('User') + chalk.hex('#30363D')(' ─── ') + chalk.greenBright(sock.user?.id || 'Unknown'));
                console.log(chalk.hex('#30363D')(' ├─ ') + chalk.hex('#C9D1D9')('Memory') + chalk.hex('#30363D')(' ─ ') + chalk.yellowBright(`${ramUsage} MB`));
                console.log(chalk.hex('#30363D')(' ├─ ') + chalk.hex('#C9D1D9')('Uptime') + chalk.hex('#30363D')(' ─ ') + chalk.yellowBright(UI.formatUptime(uptime)));
                console.log(chalk.hex('#30363D')(' ├─ ') + chalk.hex('#C9D1D9')('Errors') + chalk.hex('#30363D')(' ─ ') + chalk.yellowBright(errorRecovery.getStats().totalErrors));
                console.log(chalk.hex('#30363D')(' └─ ') + chalk.hex('#C9D1D9')('Session') + chalk.hex('#30363D')(' ─ ') + chalk.greenBright('PERSISTED ✓'));
                UI.divider();

                try {
                    if (typeof MickeyHelper?.handleConnection === 'function') {
                        await MickeyHelper.handleConnection(sock, UI);
                    }
                } catch (e) {
                    errorRecovery.logError(e, 'connection.helper');
                    UI.warning('Connection helper failed.');
                }

                if (rl) { try { rl.close(); } catch (_) {} rl = null; }
            }

            if (connection === "close") {
                isWhatsAppRunning = false;
                await cleanupPreviousSocket();

                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const errorMessage = lastDisconnect?.error?.message || 'Unknown';
                const error = lastDisconnect?.error;
                if (error) errorRecovery.logError(error, 'connection.close');

                UI.warning(`[Connection] Closed (status=${statusCode ?? 'unknown'}).`);

                // Session errors → PRESERVE session
                const isSessionError = /decrypt|no session|session|auth|credentials/i.test(errorMessage);
                if (isSessionError) {
                    UI.warning(`🔑 Session warning: ${errorMessage.substring(0, 40)}...`);
                    UI.info('🛡️ PRESERVING session - reconnecting without clearing');
                    await delay(2000);
                }

                if (statusCode === DisconnectReason.loggedOut) {
                    UI.error('🔴 Logged out permanently.');
                    UI.info('📌 Re-pair manually: node index.js --clear-session');
                    reconnectAttempts++;
                    if (reconnectAttempts < 50) {
                        const t = Math.min(5000 + (reconnectAttempts * 2000), 60000);
                        scheduleReconnect(t, `[Retry] Reconnect in ${(t / 1000).toFixed(0)}s.`);
                    }
                    return;
                }

                if (statusCode === 406 || /not[ -]?acceptable/i.test(errorMessage)) {
                    UI.warning('[Connection] not-acceptable is recoverable; keeping auth and retrying.');
                }

                const t = Math.min(3000 * (2 ** Math.min(reconnectAttempts, 5)), 60000);
                reconnectAttempts++;
                if (Date.now() - botStartTime > 3600000) reconnectAttempts = Math.max(0, reconnectAttempts - 3);
                scheduleReconnect(t, `[Retry] Reconnecting in ${(t / 1000).toFixed(0)}s (attempt ${reconnectAttempts}).`);
            }
        });

        // ────────────────────────────────────────
        // PAIRING - SHOMYONE
        // ────────────────────────────────────────
        if (!hasSession && !isPairing) {
            isPairing = true;
            let keepAliveInterval = null;
            let pairingTimeout = null;

            const stopPairingTimers = () => {
                if (keepAliveInterval) { clearInterval(keepAliveInterval); keepAliveInterval = null; }
                if (pairingTimeout) { clearTimeout(pairingTimeout); pairingTimeout = null; }
            };

            try {
                const phoneNumber = await askPhoneNumber();
                UI.info('🔑 Intercepting token stream...');
                await delay(3000);
                await sock.requestPairingCode(phoneNumber, "SHOMYONE");

                console.log('\n' + chalk.magenta.bold(' ┌────────────────────────────────────────────────────────┐'));
                console.log(chalk.magenta.bold(' │') + chalk.bgMagenta.black.bold(' 🔐 CUSTOM WHATSAPP PAIRING CODE ') + chalk.magenta.bold(' │'));
                console.log(chalk.magenta.bold(' ├────────────────────────────────────────────────────────┤'));
                console.log(chalk.magenta.bold(' │') + chalk.white.bold(' Nenda: WhatsApp ➜ Settings ➜ Linked Devices ➜ Link ') + chalk.magenta.bold('│'));
                console.log(chalk.magenta.bold(' │') + chalk.white.bold(' Kisha chagua "Link with phone number instead" ') + chalk.magenta.bold('│'));
                console.log(chalk.magenta.bold(' ├────────────────────────────────────────────────────────┤'));
                console.log(chalk.magenta.bold(' │') + chalk.greenBright.bold(' 👉 S H O M Y O N E 👈 ') + chalk.magenta.bold('│'));
                console.log(chalk.magenta.bold(' └────────────────────────────────────────────────────────┘\n'));
                UI.info('⏳ Waiting for authorization (10-30s)...');

                keepAliveInterval = setInterval(() => {
                    if (isWhatsAppRunning) stopPairingTimers();
                }, 5000);
                pairingTimeout = setTimeout(() => {
                    stopPairingTimers();
                    isPairing = false;
                }, 120000);
            } catch (err) {
                stopPairingTimers();
                isPairing = false;
                errorRecovery.logError(err, 'pairing');
                UI.error('Pairing request failed.');
                if (pairingAttempts < 3) {
                    pairingAttempts++;
                    scheduleReconnect(5000, `[Retry] Pairing retry (${pairingAttempts}/3).`);
                } else {
                    UI.error('Max pairing attempts reached.');
                    process.exit(1);
                }
            }
        }

        return sock;

    } catch (err) {
        errorRecovery.logError(err, 'startBot');
        UI.error('Socket startup failed; retry scheduled.');
        scheduleReconnect(5000, '[Retry] Startup retry in 5s.');
        return whatsappBot;
    } finally {
        isStartingBot = false;
    }
}

// ────────────────────────────────────────────────
// KEEP ALIVE & MONITORING
// ────────────────────────────────────────────────
function startKeepAlive() {
    setInterval(autoClean, CLEANUP_INTERVAL_MS);

    // Health check every 2 minutes
    setInterval(() => {
        if (!whatsappBot || !isWhatsAppRunning) return;

        try { whatsappBot.sendPresenceUpdate('available'); } catch (_) {}

        const ramUsage = process.memoryUsage().rss / 1024 / 1024;
        if (ramUsage > 500) {
            UI.warning(`⚠️ High memory: ${ramUsage.toFixed(1)}MB - cleaning...`);
            autoClean();
            if (global.gc) { try { global.gc(); } catch (_) {} }
        }
    }, 2 * 60 * 1000);

    // Status monitor every 5 minutes
    setInterval(() => {
        const status = isWhatsAppRunning ? chalk.greenBright('ONLINE') : chalk.redBright('OFFLINE');
        const ram = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
        const heap = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);
        const inboundAgeMs = lastInboundAt ? (Date.now() - lastInboundAt) : null;
        const inboundAge = inboundAgeMs !== null ? `${Math.floor(inboundAgeMs / 60000)}m ago` : 'none yet';
        console.log(chalk.hex('#30363D')(' ├─') + chalk.bgHex('#161B22').hex('#C9D1D9').bold(' MONITOR ') +
            chalk.hex('#30363D')(' status ') + status +
            chalk.hex('#30363D')(' • RSS ') + chalk.yellowBright(`${ram} MB`) +
            chalk.hex('#30363D')(' • Heap ') + chalk.yellowBright(`${heap} MB`));
        console.log(chalk.hex('#30363D')(' └─') + chalk.hex('#C9D1D9')(` inbound=${inboundUpdateCount}, ignored=${ignoredUpsertCount}, last=${lastInboundType} ${inboundAge}`));
    }, 5 * 60 * 1000);

    // Deep health check every 10 minutes
    setInterval(async () => {
        if (whatsappBot && isWhatsAppRunning) {
            try {
                await Promise.race([
                    whatsappBot.sendPresenceUpdate('available'),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('Ping timeout')), 5000))
                ]);
            } catch (err) {
                UI.warning('🔴 Health check failed - connection may be dead');
                if (!reconnectTimer) {
                    scheduleReconnect(5000, '[Recovery] Health check failed, reconnecting...');
                }
            }
        }
    }, 10 * 60 * 1000);
}

// ────────────────────────────────────────────────
// HELP
// ────────────────────────────────────────────────
async function showHelp() {
    console.log(chalk.cyan.bold('\n  📖 𝚂𝚑𝚘𝚖𝚢 𝚃𝚎𝚊𝚌𝚑 𝙻𝚊𝚗𝚍 - COMMANDS'));
    console.log(chalk.dim('  ─'.repeat(40)));
    console.log(chalk.white('  --clear-session, -c     Clear WhatsApp session'));
    console.log(chalk.white('  --help, -h              Show this help'));
    console.log(chalk.white('  --version, -v           Show version'));
    console.log(chalk.dim('  ─'.repeat(40)));
    console.log(chalk.dim('  Session Status: ') + (fs.existsSync(SESSION_DIR) ? chalk.green('Active ✅') : chalk.yellow('None ❌')));
    console.log(chalk.dim('  Auto-Clear: ') + (process.env.ENABLE_AUTO_CLEAR_SESSION === 'true' ? chalk.red('ENABLED ⚠️') : chalk.green('DISABLED ✅')));
    console.log('');
}

// ────────────────────────────────────────────────
// ENTRY POINT
// ────────────────────────────────────────────────
async function initializeBot() {
    process.on('unhandledRejection', (reason) => {
        console.error('[UnhandledRejection]', reason?.stack || reason);
    });
    process.on('uncaughtException', (err) => {
        console.error('[UncaughtException]', err?.stack || err);
    });

    // Help flags
    if (process.argv.includes('--help') || process.argv.includes('-h')) {
        await showHelp();
        process.exit(0);
    }
    if (process.argv.includes('--version') || process.argv.includes('-v')) {
        console.log(chalk.green('𝚂𝚑𝚘𝚖𝚢 𝚃𝚎𝚊𝚌𝚑 𝙻𝚊𝚗𝚍 v4.5 - PowerCore Edition'));
        process.exit(0);
    }

    ensureDirectories();
    UI.banner();
    startKeepAlive();

    const hasTelegramToken = settings.telegram?.botToken && settings.telegram.botToken?.trim()?.length > 0;
    if (hasTelegramToken && startTelegramBot) {
        try {
            await startTelegramBot();
            UI.success('📡 Telegram mainframe operational.');
        } catch (err) {
            UI.warning(`⚠️ Telegram error: ${err.message}`);
        }
    } else {
        UI.info('📱 WhatsApp standalone mode active.');
    }

    await startBot();

    process.on('SIGINT', async () => {
        console.log(chalk.yellow('\n  👋 Gracefully terminating...'));
        await cleanupPreviousSocket();
        if (rl) { try { rl.close(); } catch (_) {} }
        try { if (typeof store.writeToFile === 'function') await Promise.resolve(store.writeToFile()); } catch (_) {}
        console.log(chalk.green('  ✅ Clean shutdown complete'));
        process.exit(0);
    });
}

initializeBot().catch(err => {
    UI.error(`💀 Fatal crash: ${err.message}`);
    errorRecovery.logError(err, 'initializeBot.fatal');
    setTimeout(() => {
        UI.info('🔄 Final recovery attempt...');
        initializeBot();
    }, 10000);
});

// Exports
module.exports = { startBot, UI, errorRecovery, clearSession, backupSession };