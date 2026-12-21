const prisma = require('../config/db');

const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const EXPO_PUSH_CHUNK_SIZE = 100;

function isValidExpoPushToken(token) {
  return (
    typeof token === 'string' &&
    (token.startsWith('ExponentPushToken[') || token.startsWith('ExpoPushToken[')) &&
    token.endsWith(']')
  );
}

/**
 * Simpan atau perbarui Expo Push Token milik user saat login / buka aplikasi.
 * Jika token yang sama sebelumnya menempel pada akun lain di perangkat yang sama,
 * hapus dari akun lama agar notifikasi tidak nyasar.
 */
exports.registerPushToken = async (userId, pushToken) => {
  if (!isValidExpoPushToken(pushToken)) {
    const err = new Error('Format Expo Push Token tidak valid.');
    err.statusCode = 400;
    throw err;
  }

  await prisma.$transaction([
    prisma.users.updateMany({
      where: {
        push_token: pushToken,
        id: { not: userId },
      },
      data: { push_token: null },
    }),
    prisma.users.update({
      where: { id: userId },
      data: { push_token: pushToken },
    }),
  ]);
};

/**
 * Hapus push token saat user logout agar perangkat berhenti menerima notifikasi sesi lama.
 */
exports.clearPushToken = async (userId) => {
  await prisma.users.update({
    where: { id: userId },
    data: { push_token: null },
  });
};

/**
 * Kirim push notification ke seluruh user dengan role tertentu yang memiliki push_token aktif.
 * Bersifat best-effort (tidak melempar error ke alur transaksi utama).
 */
exports.sendPushToRoles = async (roles, payload) => {
  try {
    if (!Array.isArray(roles) || roles.length === 0) return;

    const recipients = await prisma.users.findMany({
      where: {
        role: { in: roles },
        push_token: { not: null },
      },
      select: { id: true, push_token: true },
    });

    const validRecipients = recipients.filter((u) => isValidExpoPushToken(u.push_token));
    if (validRecipients.length === 0) return;

    const messages = validRecipients.map((u) => ({
      to: u.push_token,
      sound: 'default',
      title: payload.title,
      body: payload.body,
      data: payload.data || {},
      channelId: payload.channelId || 'mars_operasional',
      priority: 'high',
    }));

    const invalidTokens = [];

    for (let i = 0; i < messages.length; i += EXPO_PUSH_CHUNK_SIZE) {
      const chunk = messages.slice(i, i + EXPO_PUSH_CHUNK_SIZE);
      const response = await fetch(EXPO_PUSH_ENDPOINT, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-encoding': 'gzip, deflate',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(chunk),
      });

      if (!response.ok) {
        console.error(`[PushNotification] Expo API error HTTP ${response.status}`);
        continue;
      }

      const result = await response.json();
      const tickets = Array.isArray(result?.data) ? result.data : [];
      tickets.forEach((ticket, idx) => {
        if (
          ticket?.status === 'error' &&
          ticket?.details?.error === 'DeviceNotRegistered' &&
          chunk[idx]?.to
        ) {
          invalidTokens.push(chunk[idx].to);
        }
      });
    }

    if (invalidTokens.length > 0) {
      await prisma.users.updateMany({
        where: { push_token: { in: invalidTokens } },
        data: { push_token: null },
      });
    }
  } catch (err) {
    console.error('[PushNotification] Gagal mengirim notifikasi:', err.message);
  }
};
