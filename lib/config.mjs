import { tmpdir } from 'node:os';
import { join } from 'node:path';

const uid = typeof process.getuid === 'function' ? process.getuid() : 'u';

export const config = {
  // Set on the cloud environment (e.g. FOUNDRY_URL=https://foundry.example.com).
  url: (process.env.FOUNDRY_URL || '').replace(/\/$/, ''),
  // Only for use outside a cloud session; in one, the proxy adds the token and this stays empty.
  token: process.env.FOUNDRY_GATE_TOKEN || '',
  socket: process.env.FOUNDRY_BRIDGE_SOCK || join(tmpdir(), `foundry-bridge-${uid}.sock`),
  logFile: process.env.FOUNDRY_BRIDGE_LOG || join(tmpdir(), `foundry-bridge-${uid}.log`),
  width: Number(process.env.FOUNDRY_BRIDGE_WIDTH || 1600),
  height: Number(process.env.FOUNDRY_BRIDGE_HEIGHT || 1000),
};
