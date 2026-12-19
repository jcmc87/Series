'use strict';
const os = require('os');
const cp = require('child_process');
const QRCode = require('qrcode');
const log = require('./logger').make('red');

const VIRTUAL = /virtualbox|vmware|vethernet|hyper-v|wsl|docker|vpn|\btap\b|\btun\b|tailscale|zerotier|loopback|bluetooth|host-only|vmnet|npcap|hamachi|nordlynx|wireguard|teredo|isatap|pseudo|openvpn|proton|vbox|virtual/i;

function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((name) => {
    if (VIRTUAL.test(name)) return;
    (ifs[name] || []).forEach((a) => {
      if (a.family !== 'IPv4' && a.family !== 4) return;
      if (a.internal || /^169\.254\./.test(a.address)) return;
      out.push({ name, address: a.address });
    });
  });
  const rank = (ip) => (/^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  out.sort((a, b) => rank(a.address) - rank(b.address));
  return out;
}

function urls(port) {
  return lanAddresses().map((a) => ({ name: a.name, url: 'http://' + a.address + ':' + port }));
}

async function qrDataUrl(text) {
  return QRCode.toDataURL(text, { margin: 1, width: 280, color: { dark: '#000000', light: '#ffffff' } });
}

async function qrTerminal(text) {
  return QRCode.toString(text, { type: 'terminal', small: true });
}

function run(cmd, args, timeout) {
  return new Promise((resolve) => {
    cp.execFile(cmd, args, { timeout: timeout || 8000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

// Avisos de red/firewall (solo Windows). Nunca lanza errores.
async function hints(port) {
  const out = [];
  if (process.platform !== 'win32') return out;
  try {
    const fw = await run('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=Series Local']);
    if (fw.err && !/Series Local/i.test(fw.stdout)) {
      out.push({
        level: 'warn', id: 'firewall',
        text: 'No existe una regla del Firewall de Windows llamada "Series Local". Si la TV o el celular no pueden abrir la pagina, ejecuta en PowerShell COMO ADMINISTRADOR:\n' +
          "New-NetFirewallRule -DisplayName 'Series Local' -Direction Inbound -Protocol TCP -LocalPort " + port + ' -Action Allow -Profile Any'
      });
    }
  } catch (e) { /* ignorar */ }
  try {
    const np = await run('powershell.exe', ['-NoProfile', '-Command', 'Get-NetConnectionProfile | Select-Object -ExpandProperty NetworkCategory'], 10000);
    if (/Public/i.test(np.stdout)) {
      out.push({
        level: 'warn', id: 'public',
        text: 'Tu red WiFi esta marcada como "Publica" en Windows (bloquea conexiones entrantes). Cambiala a "Privada": Configuracion > Red e Internet > WiFi > tu red > Tipo de perfil de red > Privada.'
      });
    }
  } catch (e) { /* ignorar */ }
  return out;
}

function generalTips(port) {
  return [
    'Si el puerto no es alcanzable desde otro dispositivo, la causa mas comun es el Firewall de Windows. En PowerShell (como administrador): New-NetFirewallRule -DisplayName \'Series Local\' -Direction Inbound -Protocol TCP -LocalPort ' + port + ' -Action Allow -Profile Any',
    'Red "Publica" vs "Privada": Windows bloquea mas conexiones entrantes en redes marcadas como Publicas. Cambia tu WiFi a "Privada".',
    'Aislamiento de clientes (AP isolation): algunos routers y casi todas las redes WiFi de invitados impiden que los dispositivos se vean entre si. Usa la red principal, no la de invitados, y desactiva "Aislamiento de clientes/AP" en el router.',
    'Recomendado: reserva una IP fija para la PC en el router (reserva DHCP por direccion MAC) para que la URL no cambie.',
    'Si la PC se suspende, la TV pierde la conexion. Desactiva la suspension: powercfg /change standby-timeout-ac 0'
  ];
}

module.exports = { lanAddresses, urls, qrDataUrl, qrTerminal, hints, generalTips };
