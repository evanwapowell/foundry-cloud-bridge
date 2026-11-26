import { tmpdir } from 'node:os';
import { join } from 'node:path';

const uid = typeof process.getuid === 'function' ? process.getuid() : 'u';

const cfg = {
  // Set on the cloud environment (e.g. FOUNDRY_URL=https://foundry.example.com).
  url: (process.env.FOUNDRY_URL || '').replace(/\/$/, ''),
  // The gate. Default: <FOUNDRY_URL>/claude-login. In a cloud session, put it on its own host (e.g.
  // https://gm-login.example.com/claude-login) and give THAT host the network secret: the proxy intercepts hosts
  // that have a secret, and intercepted connections can't upgrade to WebSocket, which Foundry needs.
  loginUrl: process.env.FOUNDRY_LOGIN_URL || '',
  // Only for use outside a cloud session; in one, the proxy adds the token and this stays empty.
  token: process.env.FOUNDRY_GATE_TOKEN || '',
  socket: process.env.FOUNDRY_BRIDGE_SOCK || join(tmpdir(), `foundry-bridge-${uid}.sock`),
  logFile: process.env.FOUNDRY_BRIDGE_LOG || join(tmpdir(), `foundry-bridge-${uid}.log`),
  width: Number(process.env.FOUNDRY_BRIDGE_WIDTH || 1280),   // smaller = faster software rendering
  height: Number(process.env.FOUNDRY_BRIDGE_HEIGHT || 800),
};
cfg.loginUrl ||= cfg.url ? `${cfg.url}/claude-login` : '';
export const config = cfg;
