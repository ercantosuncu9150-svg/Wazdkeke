const express = require('express');
const http = require('http');
const https = require('https');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');

// --- VERİ MODELİ VE KALICILIK ---
let systemState = {
    tokens: [],
    chatIds: [], // Chat ID havuzu eklendi
    messages: [],
    speed: 5, 
    isRunning: false
};

if (fs.existsSync(DATA_FILE)) {
    try {
        systemState = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } catch (e) {
        console.error("Veri dosyası okunamadı, sıfırlanıyor...", e);
    }
} else {
    fs.writeFileSync(DATA_FILE, JSON.stringify(systemState, null, 2));
}

function saveState() {
    fs.writeFileSync(DATA_FILE, JSON.stringify(systemState, null, 2));
}

// --- RENDER OTOMATİK LINK VE KEEP-ALIVE SİSTEMİ ---
const renderUrl = process.env.RENDER_EXTERNAL_URL || ""; 

if (renderUrl) {
    console.log(`[Keep-Alive] Render Canlı Linki Aktif: ${renderUrl}. 5 saniyede bir pingleniyor.`);
    const httpClient = renderUrl.startsWith('https') ? https : http;

    setInterval(() => {
        httpClient.get(renderUrl, (res) => {}).on('error', (err) => {
            console.error('[Keep-Alive] Otomatik ping hatası:', err.message);
        });
    }, 5000);
}

// --- TELEGRAM MESAJ GÖNDERME FONKSİYONU ---
function sendTelegramMessage(token, chatId, text) {
    const url = `https://api.telegram.org/bot${token}/sendMessage`;
    const data = JSON.stringify({
        chat_id: chatId,
        text: text
    });

    const options = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data)
        }
    };

    const req = https.request(url, options, (res) => {
        let body = '';
        res.on('data', (chunk) => body += chunk);
        res.on('end', () => {
            if (res.statusCode === 200) {
                logToClient(`✅ BAŞARILI -> Chat: ${chatId} | Mesaj: "${text}"`);
            } else {
                logToClient(`❌ TELEGRAM HATASI (${res.statusCode}) -> Chat: ${chatId} | Detay: ${body}`);
            }
        });
    });

    req.on('error', (e) => {
        logToClient(`🚨 BAĞLANTI HATASI -> ${e.message}`);
    });

    req.write(data);
    req.end();
}

// --- MESAJ GÖNDERME DÖNGÜSÜ ---
let workerInterval = null;
let currentTokenIndex = 0;
let currentChatIndex = 0;
let currentMessageIndex = 0;

function logToClient(message) {
    const logPayload = JSON.stringify({ type: 'log', message: `[${new Date().toLocaleTimeString()}] ${message}` });
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) client.send(logPayload);
    });
}

function startSendingLoop() {
    if (workerInterval) clearInterval(workerInterval);
    logToClient("Sistem başlatıldı. Sonsuz döngü aktif.");
    
    const loop = () => {
        if (!systemState.isRunning) return;
        if (systemState.tokens.length === 0 || systemState.chatIds.length === 0 || systemState.messages.length === 0) {
            logToClient("HATA: Token, Chat ID veya Mesaj havuzlarından biri boş! Gönderim durduruldu.");
            systemState.isRunning = false;
            saveState();
            broadcastState();
            clearInterval(workerInterval);
            return;
        }

        const token = systemState.tokens[currentTokenIndex];
        const chatId = systemState.chatIds[currentChatIndex];
        const msg = systemState.messages[currentMessageIndex];

        // Telegram API İsteğini Tetikle
        sendTelegramMessage(token, chatId, msg);

        // Sonsuz döngü indeks güncellemeleri (Her biri bağımsız döner)
        currentTokenIndex = (currentTokenIndex + 1) % systemState.tokens.length;
        currentChatIndex = (currentChatIndex + 1) % systemState.chatIds.length;
        currentMessageIndex = (currentMessageIndex + 1) % systemState.messages.length;
    };

    workerInterval = setInterval(loop, systemState.speed * 1000);
}

if (systemState.isRunning) {
    startSendingLoop();
}

function broadcastState() {
    const payload = JSON.stringify({ type: 'state', data: systemState, renderUrl });
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) client.send(payload);
    });
}

wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'state', data: systemState, renderUrl }));

    ws.on('message', (message) => {
        const parsed = JSON.parse(message);
        
        if (parsed.type === 'update') {
            systemState.tokens = parsed.data.tokens.filter(t => t.trim() !== "");
            systemState.chatIds = parsed.data.chatIds.filter(c => c.trim() !== "");
            systemState.messages = parsed.data.messages.filter(m => m.trim() !== "");
            systemState.speed = Math.max(1, parseInt(parsed.data.speed) || 5);
            
            saveState();
            logToClient("Ayarlar güncellendi ve data.json dosyasına kaydedildi.");
            
            if (systemState.isRunning) startSendingLoop();
            broadcastState();
        }
        
        if (parsed.type === 'toggle') {
            systemState.isRunning = !systemState.isRunning;
            saveState();
            if (systemState.isRunning) {
                startSendingLoop();
            } else {
                if (workerInterval) clearInterval(workerInterval);
                logToClient("Sistem durduruldu.");
            }
            broadcastState();
        }
    });
});

// --- WEB ARAYÜZÜ ---
app.get('/', (req, res) => {
    res.send(`
    <!DOCTYPE html>
    <html lang="tr">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Render Canlı Kontrol Paneli</title>
        <script src="https://cdn.tailwindcss.com"></script>
        <style>
            body { background-color: #0f172a; color: #f8fafc; }
            .glass { background: rgba(30, 41, 59, 0.7); backdrop-filter: blur(12px); border: 1px solid rgba(255,255,255,0.05); }
            ::-webkit-scrollbar { width: 6px; }
            ::-webkit-scrollbar-thumb { background: #475569; border-radius: 4px; }
            @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .5; } }
            .animate-pulse-fast { animation: pulse 1.2s cubic-bezier(0.4, 0, 0.6, 1) infinite; }
        </style>
    </head>
    <body class="p-4 md:p-8 min-h-screen flex flex-col justify-between font-sans">
        
        <div class="max-w-7xl mx-auto w-full space-y-6">
            <header class="glass p-6 rounded-2xl flex flex-col sm:flex-row justify-between items-center gap-4 shadow-xl">
                <div>
                    <h1 class="text-2xl font-bold bg-gradient-to-r from-cyan-400 to-fuchsia-500 bg-clip-text text-transparent">Matrix Control Panel</h1>
                    <p class="text-slate-400 text-sm">Telegram Otomatik Döngü Gönderici</p>
                    
                    <div class="mt-2 flex items-center gap-2 bg-slate-900/50 px-3 py-1.5 rounded-lg border border-slate-800">
                        <span id="pingIndicator" class="h-2 w-2 rounded-full bg-emerald-500 animate-pulse-fast"></span>
                        <span class="text-xs text-slate-400">Canlı Link:</span>
                        <a id="renderLink" href="#" target="_blank" class="text-xs font-mono text-cyan-400 hover:underline">Algılanıyor...</a>
                    </div>
                </div>
                <div class="flex items-center gap-4">
                    <button id="statusBtn" onclick="toggleSystem()" class="px-6 py-3 rounded-xl font-semibold shadow-lg transition-all transform active:scale-95 bg-emerald-600 hover:bg-emerald-500 text-white">
                        Sistemi Başlat
                    </button>
                </div>
            </header>

            <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div class="glass p-6 rounded-2xl space-y-4 shadow-xl lg:col-span-2">
                    <h2 class="text-xl font-semibold text-cyan-400 border-b border-slate-700 pb-2">⚙️ Havuz Ayarları</h2>
                    
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label class="block text-sm font-medium text-slate-300 mb-1">Bot Token Havuzu (Her satıra bir tane)</label>
                            <textarea id="tokensInput" class="w-full h-36 bg-slate-900/80 border border-slate-700 rounded-xl p-3 text-sm focus:outline-none focus:border-cyan-500 font-mono text-emerald-400 whitespace-pre" placeholder="123456:ABCdef..."></textarea>
                        </div>

                        <div>
                            <label class="block text-sm font-medium text-slate-300 mb-1">Chat ID Havuzu (Her satıra bir tane)</label>
                            <textarea id="chatIdsInput" class="w-full h-36 bg-slate-900/80 border border-slate-700 rounded-xl p-3 text-sm focus:outline-none focus:border-cyan-500 font-mono text-cyan-400 whitespace-pre" placeholder="-100xxxxxx veya kullanıcı ID"></textarea>
                        </div>
                    </div>

                    <div>
                        <label class="block text-sm font-medium text-slate-300 mb-1">Mesaj Havuzu (Her satıra bir mesaj)</label>
                        <textarea id="messagesInput" class="w-full h-32 bg-slate-900/80 border border-slate-700 rounded-xl p-3 text-sm focus:outline-none focus:border-cyan-500 font-mono text-amber-300 whitespace-pre" placeholder="Mesaj satırı 1&#10;Mesaj satırı 2"></textarea>
                    </div>

                    <div class="flex flex-col sm:flex-row items-center gap-4 pt-2">
                        <div class="flex-1 w-full">
                            <label class="block text-sm font-medium text-slate-300 mb-1">Mesaj Atma Hızı: <span id="speedVal" class="text-cyan-400 font-bold">5</span> sn</label>
                            <input type="range" id="speedInput" min="1" max="60" value="5" oninput="document.getElementById('speedVal').innerText=this.value" class="w-full accent-cyan-500 bg-slate-800 rounded-lg appearance-none h-2">
                        </div>
                        <button onclick="updateSettings()" class="w-full sm:w-auto bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white font-semibold py-3 px-6 rounded-xl transition-all shadow-md shrink-0">
                            Havuzları ve Hızı Güncelle
                        </button>
                    </div>
                </div>

                <div class="glass p-6 rounded-2xl flex flex-col shadow-xl lg:col-span-1">
                    <div class="flex justify-between items-center border-b border-slate-700 pb-2 mb-4">
                        <h2 class="text-xl font-semibold text-fuchsia-400">🖥️ Canlı Günlükler</h2>
                        <button onclick="document.getElementById('logs').innerHTML=''" class="text-xs bg-slate-800 hover:bg-slate-700 text-slate-400 px-2 py-1 rounded">Temizle</button>
                    </div>
                    <div id="logs" class="flex-1 bg-black/50 p-4 rounded-xl font-mono text-xs overflow-y-auto h-[380px] lg:h-[400px] space-y-1 text-slate-300">
                        <div class="text-slate-500">// Sunucuya bağlanılıyor...</div>
                    </div>
                </div>
            </div>
        </div>

        <footer class="text-center text-slate-600 text-xs mt-8">
            Render Otomatik 5s Ping Sistemi Devrede | Telegram API Integrated
        </footer>

        <script>
            let ws;
            function connect() {
                const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
                ws = new WebSocket(\`\${protocol}//\${window.location.host}\`);

                ws.onmessage = (event) => {
                    const payload = JSON.parse(event.data);
                    
                    if (payload.type === 'state') {
                        const state = payload.data;
                        document.getElementById('tokensInput').value = state.tokens.join('\\n');
                        document.getElementById('chatIdsInput').value = state.chatIds ? state.chatIds.join('\\n') : '';
                        document.getElementById('messagesInput').value = state.messages.join('\\n');
                        document.getElementById('speedInput').value = state.speed;
                        document.getElementById('speedVal').innerText = state.speed;
                        
                        const currentUrl = window.location.origin;
                        const rLink = document.getElementById('renderLink');
                        rLink.href = currentUrl;
                        rLink.innerText = currentUrl;

                        const btn = document.getElementById('statusBtn');
                        if (state.isRunning) {
                            btn.innerText = "Sistemi Durdur";
                            btn.className = "px-6 py-3 rounded-xl font-semibold shadow-lg transition-all transform active:scale-95 bg-rose-600 hover:bg-rose-500 text-white";
                        } else {
                            btn.innerText = "Sistemi Başlat";
                            btn.className = "px-6 py-3 rounded-xl font-semibold shadow-lg transition-all transform active:scale-95 bg-emerald-600 hover:bg-emerald-500 text-white";
                        }
                    }
                    
                    if (payload.type === 'log') {
                        const logsDiv = document.getElementById('logs');
                        const logLine = document.createElement('div');
                        logLine.innerText = payload.message;
                        logsDiv.appendChild(logLine);
                        logsDiv.scrollTop = logsDiv.scrollHeight;
                    }
                };

                ws.onclose = () => setTimeout(connect, 2000);
            }

            function updateSettings() {
                const tokens = document.getElementById('tokensInput').value.split('\\n');
                const chatIds = document.getElementById('chatIdsInput').value.split('\\n');
                const messages = document.getElementById('messagesInput').value.split('\\n');
                const speed = document.getElementById('speedInput').value;

                ws.send(JSON.stringify({
                    type: 'update',
                    data: { tokens, chatIds, messages, speed }
                }));
            }

            function toggleSystem() {
                ws.send(JSON.stringify({ type: 'toggle' }));
            }

            connect();
        </script>
    </body>
    </html>
    `);
});

server.listen(PORT, () => {
    console.log(`Uygulama aktif port: ${PORT}`);
});
