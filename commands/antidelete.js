const fs = require('fs');
const path = require('path');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { writeFile } = require('fs/promises');

const messageStore = new Map();
const CONFIG_PATH = path.join(__dirname, '../data/antidelete.json');
const TEMP_MEDIA_DIR = path.join(__dirname, '../tmp');

// ────────────────────────────────────────────────
// HELPERS
// ────────────────────────────────────────────────
async function downloadToBuffer(message, mediaType) {
    const stream = await downloadContentFromMessage(message, mediaType);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

if (!fs.existsSync(TEMP_MEDIA_DIR)) {
    fs.mkdirSync(TEMP_MEDIA_DIR, { recursive: true });
}

const getFolderSizeInMB = (folderPath) => {
    try {
        const files = fs.readdirSync(folderPath);
        let totalSize = 0;
        for (const file of files) {
            const filePath = path.join(folderPath, file);
            if (fs.statSync(filePath).isFile()) {
                totalSize += fs.statSync(filePath).size;
            }
        }
        return totalSize / (1024 * 1024);
    } catch (err) {
        console.error('Error getting folder size:', err);
        return 0;
    }
};

const cleanTempFolderIfLarge = () => {
    try {
        const sizeMB = getFolderSizeInMB(TEMP_MEDIA_DIR);
        if (sizeMB > 200) {
            for (const file of fs.readdirSync(TEMP_MEDIA_DIR)) {
                try { fs.unlinkSync(path.join(TEMP_MEDIA_DIR, file)); } catch {}
            }
        }
    } catch (err) {
        console.error('Temp cleanup error:', err);
    }
};

setInterval(cleanTempFolderIfLarge, 60 * 1000);

function loadAntideleteConfig() {
    try {
        if (!fs.existsSync(CONFIG_PATH)) return { enabled: false, notifyGroup: false, notifySender: true };
        return { enabled: false, notifyGroup: false, notifySender: true, ...JSON.parse(fs.readFileSync(CONFIG_PATH)) };
    } catch {
        return { enabled: false, notifyGroup: false, notifySender: true };
    }
}

function saveAntideleteConfig(config) {
    try {
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
    } catch (err) {
        console.error('Config save error:', err);
    }
}

const isOwnerOrSudo = require('../lib/isOwner');

// ────────────────────────────────────────────────
// OWNER JID HELPER (safe)
// ────────────────────────────────────────────────
function getOwnerJid(sock) {
    if (!sock?.user?.id) return null;
    return sock.user.id.split(':')[0] + '@s.whatsapp.net';
}

// ────────────────────────────────────────────────
// COMMAND HANDLER
// ────────────────────────────────────────────────
async function handleAntideleteCommand(sock, chatId, message, match) {
    const senderId = message.key.participant || message.key.remoteJid;
    const isOwner = await isOwnerOrSudo(senderId, sock, chatId);

    if (!message.key.fromMe && !isOwner) {
        return sock.sendMessage(chatId, { text: '*Only the bot owner can use this command.*' }, { quoted: message });
    }

    const config = loadAntideleteConfig();
    const action = String(match || '').trim().toLowerCase();

    if (!action) {
        return sock.sendMessage(chatId, {
            text: `*ANTIDELETE*\n\nStatus: ${config.enabled ? '✅ ON' : '❌ OFF'}\nGroup alerts: ${config.notifyGroup ? '✅ ON' : '❌ OFF'}\nSender alerts: ${config.notifySender ? '✅ ON' : '❌ OFF'}\n\n.antidelete on\n.antidelete off\n.antidelete group on/off\n.antidelete sender on/off`
        }, { quoted: message });
    }

    if (action === 'on') config.enabled = true;
    else if (action === 'off') config.enabled = false;
    else if (action === 'group on') config.notifyGroup = true;
    else if (action === 'group off') config.notifyGroup = false;
    else if (action === 'sender on') config.notifySender = true;
    else if (action === 'sender off') config.notifySender = false;
    else {
        return sock.sendMessage(chatId, { text: '*Invalid command. Use .antidelete to see usage.*' }, { quoted: message });
    }

    saveAntideleteConfig(config);
    const status = action === 'on' ? 'enabled' :
                   action === 'off' ? 'disabled' :
                   action.endsWith('on') ? 'enabled' : 'disabled';
    return sock.sendMessage(chatId, { text: `✅ *Antidelete ${status}*` }, { quoted: message });
}

// ────────────────────────────────────────────────
// STORE MESSAGE
// ────────────────────────────────────────────────
async function storeMessage(sock, message) {
    try {
        const config = loadAntideleteConfig();
        if (!config.enabled) return;
        if (!message.key?.id) return;

        const messageId = message.key.id;
        let content = '';
        let mediaType = '';
        let mediaPath = '';
        let isViewOnce = false;
        const sender = message.key.participant || message.key.remoteJid;

        const viewOnceContainer = message.message?.viewOnceMessageV2?.message || message.message?.viewOnceMessage?.message;
        if (viewOnceContainer) {
            if (viewOnceContainer.imageMessage) {
                mediaType = 'image';
                content = viewOnceContainer.imageMessage.caption || '';
                mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.jpg`);
                await writeFile(mediaPath, await downloadToBuffer(viewOnceContainer.imageMessage, 'image'));
                isViewOnce = true;
            } else if (viewOnceContainer.videoMessage) {
                mediaType = 'video';
                content = viewOnceContainer.videoMessage.caption || '';
                mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.mp4`);
                await writeFile(mediaPath, await downloadToBuffer(viewOnceContainer.videoMessage, 'video'));
                isViewOnce = true;
            }
        } else if (message.message?.conversation) {
            content = message.message.conversation;
        } else if (message.message?.extendedTextMessage?.text) {
            content = message.message.extendedTextMessage.text;
        } else if (message.message?.imageMessage) {
            mediaType = 'image';
            content = message.message.imageMessage.caption || '';
            mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.jpg`);
            await writeFile(mediaPath, await downloadToBuffer(message.message.imageMessage, 'image'));
        } else if (message.message?.stickerMessage) {
            mediaType = 'sticker';
            mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.webp`);
            await writeFile(mediaPath, await downloadToBuffer(message.message.stickerMessage, 'sticker'));
        } else if (message.message?.videoMessage) {
            mediaType = 'video';
            content = message.message.videoMessage.caption || '';
            mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.mp4`);
            await writeFile(mediaPath, await downloadToBuffer(message.message.videoMessage, 'video'));
        } else if (message.message?.audioMessage) {
            mediaType = 'audio';
            const mime = message.message.audioMessage.mimetype || '';
            const ext = mime.includes('mpeg') ? 'mp3' : (mime.includes('ogg') ? 'ogg' : 'mp3');
            mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.${ext}`);
            await writeFile(mediaPath, await downloadToBuffer(message.message.audioMessage, 'audio'));
        } else if (message.message?.documentMessage) {
            mediaType = 'document';
            const doc = message.message.documentMessage;
            const ext = (doc.fileName || 'file').split('.').pop().replace(/[^a-z0-9]/gi, '') || 'bin';
            mediaPath = path.join(TEMP_MEDIA_DIR, `${messageId}.${ext}`);
            await writeFile(mediaPath, await downloadToBuffer(doc, 'document'));
        }

        messageStore.set(messageId, {
            content,
            mediaType,
            mediaPath,
            sender,
            group: message.key.remoteJid.endsWith('@g.us') ? message.key.remoteJid : null,
            chatId: message.key.remoteJid,   // ✅ hifadhi chatId
            timestamp: new Date().toISOString()
        });

        // Anti-ViewOnce forward to owner
        if (isViewOnce && mediaType && fs.existsSync(mediaPath)) {
            try {
                const ownerNumber = getOwnerJid(sock);
                if (!ownerNumber) return;
                const senderName = sender.split('@')[0];
                const mediaOptions = {
                    caption: `*Anti-ViewOnce ${mediaType}*\nFrom: @${senderName}`,
                    mentions: [sender]
                };
                if (mediaType === 'image') {
                    await sock.sendMessage(ownerNumber, { image: { url: mediaPath }, ...mediaOptions });
                } else if (mediaType === 'video') {
                    await sock.sendMessage(ownerNumber, { video: { url: mediaPath }, ...mediaOptions });
                }
                try { fs.unlinkSync(mediaPath); } catch {}
            } catch (e) {}
        }
    } catch (err) {
        console.error('storeMessage error:', err);
    }
}

// ────────────────────────────────────────────────
// MAIN FIX: HANDLE DELETION - Tuma DM kwa aliyefuta
// ────────────────────────────────────────────────
async function handleMessageRevocation(sock, revocationMessage) {
    try {
        const config = loadAntideleteConfig();
        if (!config.enabled) return;

        const messageId = revocationMessage.message?.protocolMessage?.key?.id;
        if (!messageId) return;

        const deletedBy = revocationMessage.participant
            || revocationMessage.key.participant
            || revocationMessage.key.remoteJid;
        const chatId = revocationMessage.key.remoteJid;
        const ownerNumber = getOwnerJid(sock);
        if (!ownerNumber) return;

        // ✅ FIX: usiruke kama ni owner mwenyewe (comparison sahihi)
        const ownerNumberRaw = ownerNumber.split('@')[0];
        if (deletedBy === ownerNumber || deletedBy === sock.user?.id || deletedBy.includes(ownerNumberRaw)) {
            return;
        }

        const original = messageStore.get(messageId);
        if (!original) {
            // Hata hivyo, mjulishe owner kuwa ujumbe ulifutwa bila kuwa na copy
            try {
                await sock.sendMessage(ownerNumber, {
                    text: `🗑️ *Message Deleted*\n\nBy: @${deletedBy.split('@')[0]}\nChat: ${chatId}\n\n_(Original not captured — bot might have restarted)_`,
                    mentions: [deletedBy]
                });
            } catch {}
            return;
        }

        const sender = original.sender;
        const senderName = sender.split('@')[0];
        const deletedByName = deletedBy.split('@')[0];
        const isGroup = chatId.endsWith('@g.us');
        let groupName = '';
        if (isGroup) {
            try { groupName = (await sock.groupMetadata(chatId)).subject; } catch {}
        }

        const time = new Date().toLocaleString('en-GB', {
            timeZone: 'Africa/Dar_es_Salaam',
            hour12: true, hour: '2-digit', minute: '2-digit', second: '2-digit',
            day: '2-digit', month: 'short', year: 'numeric'
        });

        const messageText = String(original.content || '').trim();
        const preview = messageText.length > 2000
            ? `${messageText.slice(0, 2000)}...`
            : messageText;

        const reportText = [
            '╭─〔 🗑️ *DELETED MESSAGE* 〕',
            `│ 👤 From: @${senderName}`,
            `│ 🚫 Deleted By: @${deletedByName}`,
            `│ 🕒 Time: ${time}`,
            ...(isGroup ? [`│ 👥 Group: ${groupName}`] : []),
            `│ 📦 Type: ${original.mediaType || 'text'}`,
            '╰────────────────',
            ...(preview ? ['', `> ${preview.replace(/\n/g, '\n> ')}`] : []),
        ].join('\n');

        // ────────────────────────────────────────
        // 1️⃣ TUMA KWA OWNER (kama kawaida)
        // ────────────────────────────────────────
        await sendReport(sock, ownerNumber, original, reportText, [deletedBy, sender]);

        // ────────────────────────────────────────
        // 2️⃣ 🔥 TUMA DM KWA ALIYEFUTA (MPYA!)
        // ────────────────────────────────────────
        if (config.notifySender !== false) {
            try {
                const dmText = [
                    '⚠️ *UMEFUTA UJUMBE* ⚠️',
                    '',
                    `Ujumbe ulioufuta kwenye ${isGroup ? `group *${groupName}*` : 'DM'}:`,
                    '',
                    ...(preview ? [`> ${preview.replace(/\n/g, '\n> ')}`] : []),
                    ...(original.mediaType ? [`\n_(${original.mediaType} imehifadhiwa)_`] : []),
                    '',
                    '🤖 *Antidelete imekunasa!*',
                    `⏰ ${time}`
                ].join('\n');

                // Tuma maandishi
                await sock.sendMessage(deletedBy, { text: dmText });

                // Tuma media ikiwa ipo
                if (original.mediaType && fs.existsSync(original.mediaPath)) {
                    await sendMedia(sock, deletedBy, original, `📎 *Ujumbe wako uliofutwa* (${original.mediaType})`);
                }

                console.log(`[Antidelete] DM sent to deleter: ${deletedByName}`);
            } catch (dmErr) {
                console.error(`[Antidelete] Failed to DM deleter ${deletedByName}:`, dmErr.message);
            }
        }

        // ────────────────────────────────────────
        // 3️⃣ Taarifa kwa group (kama imeruhusiwa)
        // ────────────────────────────────────────
        if (config.notifyGroup && isGroup) {
            await sock.sendMessage(chatId, {
                text: `🗑️ Message deleted by @${deletedByName}`,
                mentions: [deletedBy]
            }).catch(() => {});
        }

        // Cleanup
        if (original.mediaPath && fs.existsSync(original.mediaPath)) {
            try { fs.unlinkSync(original.mediaPath); } catch {}
        }
        messageStore.delete(messageId);

    } catch (err) {
        console.error('handleMessageRevocation error:', err);
    }
}

// ────────────────────────────────────────────────
// SEND HELPERS
// ────────────────────────────────────────────────
async function sendReport(sock, jid, original, reportText, mentions) {
    if (original.mediaType && fs.existsSync(original.mediaPath)) {
        try {
            await sendMedia(sock, jid, original, reportText, mentions);
        } catch (err) {
            console.error('Deleted media send error:', err.message);
            await sock.sendMessage(jid, { text: reportText, mentions });
        }
    } else {
        await sock.sendMessage(jid, { text: reportText, mentions });
    }
}

async function sendMedia(sock, jid, original, caption, mentions = []) {
    const opts = { caption, mentions };
    switch (original.mediaType) {
        case 'image':
            return sock.sendMessage(jid, { image: { url: original.mediaPath }, ...opts });
        case 'sticker':
            return sock.sendMessage(jid, { sticker: { url: original.mediaPath }, ...opts });
        case 'video':
            return sock.sendMessage(jid, { video: { url: original.mediaPath }, ...opts });
        case 'audio':
            return sock.sendMessage(jid, {
                audio: { url: original.mediaPath },
                mimetype: 'audio/mpeg',
                ptt: false,
                ...opts
            });
        case 'document':
            return sock.sendMessage(jid, {
                document: { url: original.mediaPath },
                fileName: path.basename(original.mediaPath),
                mimetype: 'application/octet-stream',
                ...opts
            });
        default:
            return sock.sendMessage(jid, { text: caption, mentions });
    }
}

module.exports = {
    handleAntideleteCommand,
    handleMessageRevocation,
    storeMessage
};