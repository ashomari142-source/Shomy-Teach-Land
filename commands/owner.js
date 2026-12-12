const axios = require('axios');
const fs = require('fs');
const { OMMY_IMAGE_URL, OMMY_IMAGE_PATH, hasLocalOmmyImage } = require('../lib/ommyMedia');
const { ButtonV2 } = require('../lib/messageBuilder');

// ═══════════════════════════════════════════════════════════════
// 👑 OWNER PROFILE COMMAND - MODERN & PROFESSIONAL
// ═══════════════════════════════════════════════════════════════

const CONFIG = {
    FOOTER: '© SHOMY TEACH TECHNOLOGY',
    OWNER: {
        NAME: 'Shomy Teach',
        TITLE: 'Base Developer & Creator',
        LOCATION: 'Tanzania 🇹🇿',
        PHONE_1: '255790991272',
        PHONE_2: '255612130873'
    },
    IMAGE_PATH: OMMY_IMAGE_PATH
};

const ownerCommand = async (sock, chatId, message) => {
    const safeMessage = message || {};
    const messageKey = safeMessage.key || {};
    const mentionJid = messageKey.participant || messageKey.remoteJid;

    try {
        // ────────────────────────────────────────────────
        // 1. MODERN MESSAGE UI (Clean & Professional)
        // ────────────────────────────────────────────────
        const profileText = `
👑 *${CONFIG.OWNER.NAME.toUpperCase()}*
_${CONFIG.OWNER.TITLE}_

📍 *Location:* ${CONFIG.OWNER.LOCATION}
🟢 *Status:* Active Developer

📱 *Contact Lines*
• +${CONFIG.OWNER.PHONE_1}
• +${CONFIG.OWNER.PHONE_2}

✨ _Thank you for using my bot!_`.trim();

        // ────────────────────────────────────────────────
        // 2. IMAGE LOADING (Local -> Remote Fallback)
        // ────────────────────────────────────────────────
        let profileImage = null;
        try {
            if (hasLocalOmmyImage()) {
                profileImage = fs.readFileSync(CONFIG.IMAGE_PATH);
            } else {
                const response = await axios.get(OMMY_IMAGE_URL, { responseType: 'arraybuffer', timeout: 10000 });
                profileImage = Buffer.from(response.data);
            }
        } catch (err) {
            console.warn('[Owner] Image loading failed, proceeding without thumbnail.');
        }

        // ────────────────────────────────────────────────
        // 3. SEND MESSAGE
        // ────────────────────────────────────────────────
        const builder = new ButtonV2(sock)
            .setTitle(CONFIG.OWNER.NAME)
            .setSubtitle(CONFIG.OWNER.TITLE)
            .setBody(profileText)
            .setFooter(CONFIG.FOOTER)
            .setContextInfo({
                forwardingScore: 1,
                isForwarded: true,
                mentionedJid: mentionJid ? [mentionJid] : []
            });

        if (profileImage) builder.setThumbnail(profileImage);

        // Ongeza vitufe (Buttons)
        builder.button('☎️ Call Line 1', `phone:${CONFIG.OWNER.PHONE_1}`);
        builder.button('☎️ Call Line 2', `phone:${CONFIG.OWNER.PHONE_2}`);

        await builder.send(chatId, { quoted: message, fallbackText: profileText });

    } catch (error) {
        console.error('[Owner] Error:', error.message);
        
        // Fallback salama kama mfumo mzima umefeli
        await sock.sendMessage(chatId, { 
            text: `❌ *Error*\n\nImeshindikana kupakia profile. Tafadhali jaribu tena baadaye.` 
        }, { quoted: message }).catch(() => {});
    }
};

module.exports = ownerCommand;