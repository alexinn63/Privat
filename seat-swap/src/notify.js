'use strict';

/**
 * Outbound messages. Each provider is used only if its env vars are set;
 * otherwise the message is printed to the console (dev mode). Every message
 * is also stored in the in-app inbox, so the app works without any provider.
 *
 *   Email:     RESEND_API_KEY, MAIL_FROM            (https://resend.com)
 *   WhatsApp:  WHATSAPP_TOKEN, WHATSAPP_PHONE_ID    (Meta WhatsApp Cloud API)
 *              WHATSAPP_TEMPLATE (approved template with one {{1}} body param)
 *   SMS (login codes only): TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM
 *
 * NOTE: these provider calls are written against the public API docs but have
 * NOT been tested with real keys.
 */

const env = process.env;

const providers = {
  email: Boolean(env.RESEND_API_KEY && env.MAIL_FROM),
  whatsapp: Boolean(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID && env.WHATSAPP_TEMPLATE),
  sms: Boolean(env.TWILIO_SID && env.TWILIO_TOKEN && env.TWILIO_FROM),
};

async function sendEmail(to, subject, text) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to, subject, text }),
  });
  if (!r.ok) throw new Error(`email ${r.status}`);
}

async function sendWhatsApp(toPhone, text) {
  const r = await fetch(`https://graph.facebook.com/v20.0/${env.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: toPhone.replace(/^\+/, ''),
      type: 'template',
      template: {
        name: env.WHATSAPP_TEMPLATE,
        language: { code: env.WHATSAPP_LANG || 'en' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: text.slice(0, 1000) }] }],
      },
    }),
  });
  if (!r.ok) throw new Error(`whatsapp ${r.status}`);
}

async function sendSms(toPhone, text) {
  const body = new URLSearchParams({ To: toPhone, From: env.TWILIO_FROM, Body: text });
  const auth = Buffer.from(`${env.TWILIO_SID}:${env.TWILIO_TOKEN}`).toString('base64');
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_SID}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!r.ok) throw new Error(`sms ${r.status}`);
}

function createNotifier(db, { log = console.log } = {}) {
  const insert = db.prepare(
    'INSERT INTO notifications (user_id, channel, kind, payload, delivered) VALUES (?, ?, ?, ?, ?)'
  );

  /** Login code. Returns true if it went to a real provider. */
  async function sendLoginCode(contact, contactType, code) {
    const text = `Seat Swap code: ${code}`;
    try {
      if (contactType === 'email' && providers.email) { await sendEmail(contact, text, text); return true; }
      if (contactType === 'phone' && providers.sms) { await sendSms(contact, text); return true; }
    } catch (e) {
      log(`[notify] login code delivery failed: ${e.message}`);
      return false;
    }
    log(`[dev] login code for ${contact}: ${code}`);
    return false;
  }

  /** Message to a user: always stored in-app, also sent on their preferred channel. */
  async function toUser(user, kind, { subject, text, data = {} }) {
    let channel = 'console';
    let delivered = 0;
    try {
      if (user.notify_channel === 'whatsapp' && user.contact_type === 'phone' && providers.whatsapp) {
        await sendWhatsApp(user.contact, text); channel = 'whatsapp'; delivered = 1;
      } else if (user.contact_type === 'email' && providers.email) {
        await sendEmail(user.contact, subject, text); channel = 'email'; delivered = 1;
      } else {
        log(`[dev] -> ${user.contact} (${user.notify_channel}): ${text}`);
      }
    } catch (e) {
      log(`[notify] delivery to user ${user.id} failed: ${e.message}`);
    }
    insert.run(user.id, channel, kind, JSON.stringify({ subject, text, ...data }), delivered);
  }

  return { sendLoginCode, toUser, providers };
}

module.exports = { createNotifier, providers };
