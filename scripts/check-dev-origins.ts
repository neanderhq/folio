import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { blockCrossSiteDEV } from 'next/dist/server/lib/router-utils/block-cross-site-dev';
import config from '../next.config';

// Exercise the installed Next guard with the application's real configuration.
// Dev chunks and HMR must work through both native Neander preview origins;
// unrelated websites must still be denied.
function request(headers: Record<string, string>, expectedBlocked: boolean) {
  const socket = new Socket(), req = new IncomingMessage(socket);
  req.url = '/_next/static/chunks/fictional-preview.js';
  req.headers = headers;
  const res = new ServerResponse(req);
  const blocked = blockCrossSiteDEV(req, res, config.allowedDevOrigins, '127.0.0.1');
  assert.equal(blocked, expectedBlocked, JSON.stringify(headers));
  if (blocked) assert.equal(res.statusCode, 403);
  res.destroy(); socket.destroy();
}
for (const origin of ['https://app-fictional.preview.neander.ai', 'https://app-fictional.preview-staging.neander.ai', 'http://localhost:3468']) {
  request({origin}, false);
  request({'sec-fetch-mode':'no-cors','sec-fetch-site':'cross-site',referer:origin+'/'}, false);
}
for (const origin of ['https://unrelated.example.test', 'https://app.preview-staging.neander.ai.unrelated.example.test', 'null']) {
  request({origin}, true);
  request({'sec-fetch-mode':'no-cors','sec-fetch-site':'cross-site',referer:origin}, true);
}
console.log('Native production/staging preview Origin and no-cors Referer accepted; unrelated, suffix-spoofed and opaque origins denied.');
