import { useEffect, useState } from 'react';
import { Globe, ShieldCheck, Wifi, X } from 'lucide-react';

interface NetworkInfoResponse {
  host: string;
  port: number;
  wsPath: string;
  lanAddresses: string[];
  exampleLanWsUrls: string[];
  configuredRemoteWssUrl: string | null;
}

interface SetupGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  onApplyWsUrl: (url: string) => void;
}

export function SetupGuideModal({ isOpen, onClose, onApplyWsUrl }: SetupGuideModalProps) {
  const [netInfo, setNetInfo] = useState<NetworkInfoResponse | null>(null);
  const [tab, setTab] = useState<'LAN' | 'REMOTE' | 'DEMO'>('LAN');

  useEffect(() => {
    if (!isOpen) return;
    fetch('/api/network-info')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setNetInfo(data);
      })
      .catch(() => {
        setNetInfo(null);
      });
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-guide-title"
    >
      <div className="w-full max-w-3xl max-h-[88vh] flex flex-col bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="setup-guide-title" className="text-lg font-semibold text-slate-900">
              Live Two-Laptop Network Setup & Deployment Guide
            </h2>
            <p className="text-sm text-slate-500 mt-0.5">
              Connect two physical laptops over Same Wi-Fi (LAN) or across Different Networks (WSS).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close setup guide"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-6 pt-4 border-b border-slate-200 flex gap-2">
          <button
            type="button"
            onClick={() => setTab('LAN')}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === 'LAN'
                ? 'border-sky-600 text-sky-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Same Wi-Fi (LAN)
          </button>
          <button
            type="button"
            onClick={() => setTab('REMOTE')}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === 'REMOTE'
                ? 'border-sky-600 text-sky-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Different Networks (WSS)
          </button>
          <button
            type="button"
            onClick={() => setTab('DEMO')}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              tab === 'DEMO'
                ? 'border-sky-600 text-sky-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Hackathon Demo Script
          </button>
        </div>

        <div className="p-6 overflow-y-auto ww-scroll space-y-5 text-sm text-slate-700">
          {tab === 'LAN' && (
            <>
              <div className="flex items-start gap-3 pb-4 border-b border-slate-200">
                <Wifi className="w-5 h-5 text-sky-600 shrink-0 mt-0.5" />
                <div>
                  <h3 className="font-semibold text-slate-900">
                    Same Wi-Fi Network Architecture (Bound to 0.0.0.0)
                  </h3>
                  <p className="text-slate-600 mt-1">
                    The WINDOWWISE backend server binds to <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">0.0.0.0:{netInfo?.port ?? 3000}</code> so any second laptop on the same Wi-Fi network can reach both the web UI and the <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">/ws</code> WebSocket relay. Both laptops must be on a network that permits device-to-device (non-isolated) LAN traffic.
                  </p>
                </div>
              </div>

              {netInfo && netInfo.lanAddresses.length > 0 && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2">
                  <div className="text-xs font-medium text-slate-500">
                    Detected Host LAN IPv4 Addresses (this server)
                  </div>
                  {netInfo.exampleLanWsUrls.map((wsUrl) => (
                    <div
                      key={wsUrl}
                      className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs bg-white border border-slate-200 rounded px-3 py-2"
                    >
                      <span className="text-slate-900">{wsUrl}</span>
                      <button
                        type="button"
                        onClick={() => {
                          onApplyWsUrl(wsUrl);
                          onClose();
                        }}
                        className="px-3 py-1 text-xs font-sans font-medium text-sky-700 bg-sky-50 hover:bg-sky-100 rounded transition-colors"
                      >
                        Use URL
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-2">
                <h4 className="font-semibold text-slate-900">1. Find Laptop 1 LAN IPv4 on Windows</h4>
                <pre className="bg-slate-900 text-slate-100 rounded-lg p-3 font-mono text-xs overflow-x-auto">
{`ipconfig
# Look under "Wireless LAN adapter Wi-Fi" -> IPv4 Address (example: 192.168.1.10)`}
                </pre>
                <p className="text-xs text-slate-500">
                  Note: <code className="font-mono">192.168.1.10</code> is an example only—always substitute your host laptop&apos;s actual IPv4 address.
                </p>
              </div>

              <div className="space-y-2">
                <h4 className="font-semibold text-slate-900">2. Windows Defender Firewall Rule (Laptop 1)</h4>
                <p className="text-slate-600">
                  Open PowerShell as Administrator on Laptop 1 and allow inbound TCP port <span className="font-mono">3000</span> on Private networks so Laptop 2 can connect:
                </p>
                <pre className="bg-slate-900 text-slate-100 rounded-lg p-3 font-mono text-xs overflow-x-auto">
{`New-NetFirewallRule -DisplayName "WINDOWWISE Relay 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private`}
                </pre>
              </div>

              <div className="space-y-2">
                <h4 className="font-semibold text-slate-900">3. Connect Laptop 2</h4>
                <ol className="list-decimal pl-5 space-y-1 text-slate-600">
                  <li>Open <span className="font-mono text-slate-900">http://&lt;LAPTOP-1-IPV4&gt;:3000</span> in Laptop 2&apos;s browser.</li>
                  <li>Switch to <strong>Live Device Mode</strong> and open <strong>Receiver</strong>.</li>
                  <li>Confirm WebSocket URL is <span className="font-mono text-slate-900">ws://&lt;LAPTOP-1-IPV4&gt;:3000/ws</span> and click <strong>Connect</strong>.</li>
                  <li>Enter Laptop 1&apos;s 6-character pairing code, compare the 16-digit safety fingerprint out-of-band, and confirm on both laptops.</li>
                </ol>
              </div>
            </>
          )}

          {tab === 'REMOTE' && (
            <>
              <div className="flex items-start gap-3 pb-4 border-b border-slate-200">
                <Globe className="w-5 h-5 text-teal-600 shrink-0 mt-0.5" />
                <div>
                  <h3 className="font-semibold text-slate-900">
                    Different Networks (Public Hosted WSS Backend Required)
                  </h3>
                  <p className="text-slate-600 mt-1">
                    Localhost and private LAN IPs (<span className="font-mono">192.168.x.x</span>) are never reachable across separate Wi-Fi networks or cellular hotspots. To communicate across different networks, deploy the Node.js relay server to a persistent WebSocket host with TLS (<span className="font-mono">wss://</span>).
                  </p>
                </div>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-amber-950">
                <div className="font-semibold text-sm">Remote WSS Configuration Status</div>
                <p className="text-xs mt-1">
                  {netInfo?.configuredRemoteWssUrl ? (
                    <>
                      Configured <span className="font-mono">VITE_WSS_URL</span>:{' '}
                      <span className="font-mono font-semibold">{netInfo.configuredRemoteWssUrl}</span>
                    </>
                  ) : (
                    <>
                      No hosted <span className="font-mono">VITE_WSS_URL</span> is configured yet. Deploy the backend first, then paste your live <span className="font-mono">wss://&lt;your-host&gt;/ws</span> URL into the WebSocket URL field on both laptops (or set <span className="font-mono">VITE_WSS_URL</span> in <span className="font-mono">.env</span>).
                    </>
                  )}
                </p>
              </div>

              <div className="space-y-2">
                <h4 className="font-semibold text-slate-900">Deploying Backend to Render / Railway / Fly.io</h4>
                <ol className="list-decimal pl-5 space-y-1.5 text-slate-600">
                  <li>Push this repository to GitHub and create a Node.js Web Service (Node 22.5+ required for built-in <span className="font-mono">node:sqlite</span>).</li>
                  <li>Set Build Command: <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">npm install && npm run build</code>.</li>
                  <li>Set Start Command: <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">NODE_ENV=production npm start</code>.</li>
                  <li>Set environment variables: <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">HOST=0.0.0.0</code>, <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">PORT=3000</code> (or platform-injected <span className="font-mono">PORT</span>), and <code className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">SQLITE_DB_PATH=./data/windowwise.sqlite</code>.</li>
                  <li>Verify <span className="font-mono">https://&lt;your-service&gt;/api/health</span> returns <span className="font-mono">{`{"status":"ok"}`}</span>, then configure both laptops with <span className="font-mono">wss://&lt;your-service&gt;/ws</span>.</li>
                </ol>
              </div>

              <div className="flex items-start gap-3 bg-slate-50 border border-slate-200 rounded-lg p-4">
                <ShieldCheck className="w-5 h-5 text-slate-700 shrink-0 mt-0.5" />
                <div className="text-xs text-slate-600">
                  <strong className="text-slate-900">Zero-Knowledge Relay & Hackathon Scope Note:</strong> Private ECDH keys and HKDF-derived AES-GCM / HMAC keys remain exclusively in browser memory and are never sent to the relay server. This is a hackathon engineering implementation, not a production-certified HSM/KMS system.
                </div>
              </div>
            </>
          )}

          {tab === 'DEMO' && (
            <div className="space-y-4">
              <div>
                <h3 className="font-semibold text-slate-900">Demo 1 — Deterministic Simulation Comparison</h3>
                <ol className="list-decimal pl-5 mt-2 space-y-1 text-slate-600">
                  <li>Stay in <strong>Simulation Mode</strong> and open <strong>Simulator</strong>.</li>
                  <li>Choose <strong>Flood Monitoring</strong> with seed <span className="font-mono">202604</span> and click <strong>Run Comparison</strong>.</li>
                  <li>Show that both FIFO and WINDOWWISE ran against the exact same generated network trace and loss table.</li>
                  <li>Inspect the <strong>Queue &amp; Packets</strong> tab to display real CBOR hex bytes, 12-byte nonces, AAD status, and priority scores.</li>
                  <li>Open <strong>Performance</strong> to walk through all seven computed metrics and switch scenario to <strong>Human SOS</strong> to repeat.</li>
                </ol>
              </div>
              <div className="pt-4 border-t border-slate-200">
                <h3 className="font-semibold text-slate-900">Demo 2 — Real Two-Laptop Encrypted Communication</h3>
                <ol className="list-decimal pl-5 mt-2 space-y-1 text-slate-600">
                  <li>Switch both laptops to <strong>Live Device Mode</strong> and connect to the same WebSocket relay (<span className="font-mono">ws://&lt;LAN-IP&gt;:3000/ws</span> or hosted <span className="font-mono">wss://</span>).</li>
                  <li>Laptop 1 (Sender): Create pairing session to generate a 6-character code and QR code.</li>
                  <li>Laptop 2 (Receiver): Open <strong>Receiver</strong>, enter the pairing code, and derive ECDH P-256 + HKDF keys.</li>
                  <li>Compare the 16-digit safety fingerprints verbally and click <strong>Confirm Fingerprint Match</strong> on both laptops.</li>
                  <li>Laptop 1: Queue an SOS or Flood Alert (3 encrypted CBOR layers), open a short byte-constrained window, and transmit.</li>
                  <li>Laptop 2: Observe real encrypted packets arriving, AES-GCM + AAD verification, PARTIAL vs COMPLETE incident aggregation, and HMAC-SHA-256 ACK generation.</li>
                  <li>Close the window or disconnect briefly to show pending layers stay queued and retry cleanly after reconnection.</li>
                </ol>
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
