// Socket.IO: authenticated with the same JWT as the REST API.
//
// The crew app sends its location over HTTPS (POST /tracking/location or /tracking/batch), which
// works from a background service and survives patchy mobile networks. Sockets are for watching.
//
// Client -> server
//   bus:subscribe         { busId }                    (any role) joins room bus:<id>, ack { ok, location, eta }
//   bus:unsubscribe       { busId }
// Server -> client
//   bus:location, bus:status, bus:crowd, bus:message, trip:started, trip:completed,
//   notification:new, admin:alert, admin:sos, ops:event, bus:parking, lost:new
const { Server } = require('socket.io');
const env = require('../config/env');
const { authenticate } = require('../middleware/auth');
const v = require('../validators');
const realtime = require('../services/realtime');
const trackingService = require('../services/trackingService');
const locationModel = require('../models/locationModel');
const AppError = require('../utils/AppError');

function toAckError(err) {
  if (err instanceof AppError) return { ok: false, error: { code: err.code, message: err.message } };
  console.error('[socket]', err);
  return { ok: false, error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } };
}

/** Wraps a handler: validates input, checks role, always replies through the ack callback. */
function handler(socket, { role, schema }, fn) {
  return async (raw, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      if (role && !role.includes(socket.user.role)) throw AppError.forbidden();
      let data = raw;
      if (schema) {
        const parsed = schema.safeParse(raw || {});
        if (!parsed.success) throw AppError.badRequest('Invalid data.', parsed.error.issues.map((i) => i.path.join('.')));
        data = parsed.data;
      }
      reply({ ok: true, ...(await fn(data)) });
    } catch (err) {
      reply(toAckError(err));
    }
  };
}

function initSockets(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: env.corsOrigins, credentials: true },
    pingInterval: 20000,
    pingTimeout: 20000,
  });
  realtime.setIo(io);

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || (socket.handshake.headers.authorization || '').replace(/^Bearer /, '');
    authenticate(token).then(
      (user) => { socket.user = user; next(); },
      (err) => next(new Error(err.code === 'TOKEN_EXPIRED' ? 'TOKEN_EXPIRED' : 'UNAUTHORIZED')),
    );
  });

  io.on('connection', (socket) => {
    const { user } = socket;
    socket.join(`user:${user.id}`);
    if (user.role === 'ADMIN' || user.role === 'TRANSPORT') socket.join('admins');

    socket.on('bus:subscribe', handler(socket, { schema: v.chooseBus }, async ({ busId }) => {
      socket.join(`bus:${busId}`);
      const live = await locationModel.getLive(busId);
      return { location: live, eta: trackingService.getPassengerEta(busId, live && live.received_at) };
    }));
    socket.on('bus:unsubscribe', handler(socket, { schema: v.chooseBus }, async ({ busId }) => {
      socket.leave(`bus:${busId}`);
      return {};
    }));

  });

  return io;
}

module.exports = { initSockets };
