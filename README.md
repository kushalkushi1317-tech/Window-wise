# WINDOWWISE

**Intelligent Communication When Connectivity Is Limited**

WINDOWWISE is a full-stack communication protocol, deterministic simulator, and encrypted two-laptop WebSocket messaging system engineered for short, unpredictable connectivity windows.

Instead of traditional FIFO queuing (which can waste brief connectivity bursts on low-priority routine telemetry while an emergency waits), WINDOWWISE splits every incident into **three independently encrypted atomic CBOR layers** and applies **Fresh Priority Transmission (FPT)** to transmit the highest-value complete layer that fits the active window.

---

## Project Structure

```text
windowwise/
├── server.ts                       # Full-stack Express + Vite (dev) / dist (prod) + WebSocket relay on 0.0.0.0:3000
├── server/
│   ├── db.ts                       # SQLite persistence (node:sqlite) for pairing sessions & offline opaque packet buffering
│   └── relay.ts                    # WebSocket relay, Zod validation, pairing codes, routing, LAN IPv4 discovery
├── src/
│   ├── protocol/
│   │   ├── types.ts                # 3-layer schemas, delivery states, error codes, wire packet types
│   │   ├── cbor.ts                 # RFC 8949 CBOR encoding/decoding (cborg) & canonical AAD bytes
│   │   ├── crypto.ts               # Web Crypto ECDH P-256, HKDF-SHA-256, AES-GCM-256 + AAD, unique nonces, HMAC-SHA-256 ACKs
│   │   ├── layers.ts               # Independent 3-layer message builder
│   │   └── receiverEngine.ts       # Replay window, duplicate detection, decryption, incident aggregation (PARTIAL/COMPLETE)
│   ├── scheduler/
│   │   ├── priority.ts             # WINDOWWISE Fresh Priority Transmission scheduler + anti-starvation aging
│   │   └── fifo.ts                 # Baseline FIFO scheduler using identical expiry & atomic window-fit rules
│   ├── simulator/
│   │   ├── prng.ts                 # Deterministic Mulberry32 PRNG
│   │   ├── floodDetector.ts        # Rolling mean/std-dev, rate-of-rise, 4.20m hard danger, sensor fault spike filter
│   │   ├── scenarios.ts            # Flood Monitoring & Human SOS shared trace generators
│   │   └── engine.ts               # Headless discrete-time comparison engine & 7 metrics calculator
│   ├── live/
│   │   ├── client.ts               # Live WebSocket client, bounded backoff, pairing, app-level window controller
│   │   └── useLiveDevice.ts        # React hook for Live Device Mode
│   └── components/                 # 5-page responsive dashboard + QR code & Network Setup Guide
├── tests/
│   ├── protocol.test.ts            # Tests 1–12: CBOR, AES-GCM, tamper, AAD, ECDH, HKDF, nonces, HMAC ACK, duplicate, replay
│   ├── simulator.test.ts           # Tests 13–18: atomic window fit, ACK-loss retry, FIFO, FPT priority, emergency override, shared trace
│   └── live_integration.test.ts    # Tests 19–20: real Express/WS relay + 2 independent WebSocket clients end-to-end
└── .env.example
```

---

## Requirements

- **Node.js 22.5+** (uses built-in `node:sqlite` and Web Crypto API with zero native C++ build tools required on Windows/macOS/Linux).

## Setup & Startup Commands

```bash
# 1. Install dependencies
npm install

# 2. Copy environment template
cp .env.example .env

# 3. Start full-stack backend + frontend dev server (binds to 0.0.0.0:3000)
npm run dev
```

### Separate Startup Commands (if running frontend and backend independently)

- **Backend + Relay Server:** `npm run dev:server` (runs `tsx server.ts` on `0.0.0.0:3000`, WebSocket at `/ws`)
- **Frontend Only (Vite):** `npm run dev:client` (runs `vite --port=5173 --host=0.0.0.0`)
- **Production Build & Start:**
  ```bash
  npm run build
  NODE_ENV=production npm start
  ```

---

## Running Automated Tests

```bash
npm test
```

Runs all 20 protocol, cryptographic, scheduler, deterministic simulator, and live two-client WebSocket integration tests via `tsx --test`.

---

## Live Two-Laptop Communication Setup

### A. Same Wi-Fi Network (LAN)

1. Connect **Laptop 1** and **Laptop 2** to the same Wi-Fi network (must allow device-to-device LAN communication; avoid guest/AP-isolated hotspots).
2. Start the server on Laptop 1 (`npm run dev`). It binds to `0.0.0.0:3000`.
3. On Windows (Laptop 1), discover your LAN IPv4 address:
   ```cmd
   ipconfig
   ```
   Look under **Wireless LAN adapter Wi-Fi → IPv4 Address** (for example, `192.168.1.10` — substitute your actual IP).
4. Allow inbound TCP port `3000` in Windows Defender Firewall (Administrator PowerShell):
   ```powershell
   New-NetFirewallRule -DisplayName "WINDOWWISE Relay 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
   ```
5. On Laptop 1, open `http://localhost:3000`, switch to **Live Device Mode → Live Sender**, connect to `ws://<LAPTOP-1-IP>:3000/ws`, and click **Create Pairing**.
6. On Laptop 2, open `http://<LAPTOP-1-IP>:3000`, switch to **Live Device Mode → Receiver**, connect to `ws://<LAPTOP-1-IP>:3000/ws`, enter the 6-character pairing code, compare the 16-digit safety fingerprints out-of-band, and confirm on both laptops.

### B. Different Networks (Hosted WSS Backend)

Localhost and private LAN IPs cannot communicate across separate networks. To communicate across different Wi-Fi networks or hotspots:

1. Deploy this repository to a Node.js host that supports persistent WebSockets and TLS (e.g., Render, Railway, or Fly.io) using Node 22.5+.
2. Build command: `npm install && npm run build`
3. Start command: `NODE_ENV=production npm start`
4. Environment variables on host:
   - `HOST=0.0.0.0`
   - `PORT=3000` (or platform-assigned port)
   - `SQLITE_DB_PATH=./data/windowwise.sqlite`
5. Set `VITE_WSS_URL=wss://<your-deployed-host>/ws` in `.env` (or paste `wss://<your-deployed-host>/ws` directly into the WebSocket URL field in the UI on both laptops).

---

## Security & Hackathon Scope Note

- Private ECDH P-256 keys and HKDF-derived AES-GCM-256 / HMAC-SHA-256 keys remain strictly in browser memory and are never transmitted to or stored on the relay server.
- The relay server routes opaque CBOR ciphertexts and ACKs only, and never decrypts or modifies encrypted payloads.
- This is a hackathon engineering implementation, not a production-certified hardware security module (HSM) or enterprise key management system.
- Coordinates and sensor telemetry in Simulation Mode are explicitly simulated and do not contact real emergency services.
