# Mi Netflix casero (servidor local de series)

Servidor web local en Node.js para ver tus series y películas desde el navegador de cualquier dispositivo de tu red WiFi (Android TV / OTT de Claro, celulares, tablets y otras PCs), sin apps nativas y sin convertir archivos a mano.

Los archivos originales **jamás se modifican, mueven ni borran** (solo lectura).

---

## Instalación y arranque (PowerShell)

1. **Instala Node.js 18+ LTS** (si aún no lo tienes):
   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```
   Cierra y vuelve a abrir PowerShell. Verifica con `node -v`.

2. **(Opcional pero recomendado) Instala FFmpeg en el sistema**:
   ```powershell
   winget install Gyan.FFmpeg
   ```
   Si no está en el `PATH`, el proyecto usa automáticamente `ffmpeg-static` y `ffprobe-static` instalados por `npm install`.

3. **Instala dependencias**:
   ```powershell
   cd C:\Proyectos\series
   npm install
   ```
   El script `postinstall` copia `hls.js` a `public/vendor/hls.min.js` para funcionar **sin internet**.

4. **Arranca el servidor**:
   ```powershell
   npm start
   ```
   O haz doble clic en `iniciar.bat` (verifica Node/FFmpeg, instala dependencias si faltan, abre el navegador y reinicia el servidor si se cae).

5. **Abre desde tu TV, celular o tablet**:
   - En la consola verás la URL de tu red local (por ejemplo `http://192.168.1.50:8080`) y un **código QR**.
   - También puedes abrir `/conectar` para ver el QR en pantalla.
   - En la Android TV / OTT, para dejarla lista como pantalla receptora, abre `/pantalla` y pulsa **OK** una vez en el botón *«Presiona OK para activar»*.
   - Para verificar qué soporta realmente el navegador de tu TV o celular, abre `/diagnostico`.

---

## Cómo funciona la reproducción automática

Al abrir un capítulo, el servidor analiza el archivo con `ffprobe` y el navegador reporta sus capacidades (`canPlayType`, `MediaSource.isTypeSupported`, HLS nativo, `hls.js`). Se elige el modo más barato que funcione:

1. **Directo**: MP4/M4V/MOV/WebM compatibles, servidos con `Range` (`206 Partial Content`, `Accept-Ranges`).
2. **Remux**: video H.264 8-bit y audio AAC/MP3 dentro de MKV/AVI/TS. FFmpeg reempaqueta a HLS con `-c copy` (casi sin CPU).
3. **Audio transcodificado**: video H.264 compatible + audio AC3/EAC3/DTS/multicanal → `-c:v copy` y audio a AAC estéreo.
4. **Transcodificación completa**: HEVC/H.265, 10-bit, HDR, MPEG-4/DivX, etc. → H.264 `yuv420p` perfil High nivel 4.1 + AAC. Detecta aceleración por hardware (`h264_nvenc`, `h264_qsv`, `h264_amf`) y cae a `libx264 -preset veryfast` si falla.
5. **Último recurso (`fmp4`)**: si el navegador no soporta MSE ni HLS, envía MP4 fragmentado por streaming.

Si un modo falla, baja automáticamente al siguiente y recuerda por dispositivo el modo que sí funcionó. En el reproductor también tienes el botón **«¿Problemas para reproducir?»** para forzar transcodificación completa.

---

## Pruebas automáticas

Para generar videos de prueba en todos los formatos (MP4 H.264/AAC, MKV H.264/AAC, MKV H.264/AC3, MKV HEVC 10-bit, WebM VP9/Opus, AVI MPEG-4, MKV con 2 audios y subtítulos SRT, más subtítulo externo Latin-1) y validar todo el pipeline:

```powershell
npm run test:media
```

---

## Solución de problemas (Windows y red WiFi)

### La TV o el celular no abren `http://IP:8080`
1. **Firewall de Windows**: ejecuta en **PowerShell como administrador**:
   ```powershell
   New-NetFirewallRule -DisplayName 'Series Local' -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -Profile Any
   ```
2. **Red «Pública» vs «Privada»**: si tu WiFi está marcada como *Pública*, Windows bloquea conexiones entrantes. Cámbiala a *Privada* en Configuración → Red e Internet → WiFi → tu red → Tipo de perfil de red → **Privada**.
3. **Aislamiento de clientes (AP Isolation) / WiFi de invitados**: usa la red WiFi principal y desactiva *Aislamiento de clientes / AP* en tu router.
4. **IP fija**: recomienda reservar la IP de tu PC en el router (*DHCP Reservation* por dirección MAC) para que la dirección no cambie.
5. **Suspensión de Windows**: si la PC se suspende, la TV pierde la conexión:
   ```powershell
   powercfg /change standby-timeout-ac 0
   ```

### Pantalla en blanco en navegador antiguo de TV
- El frontend evita `?.`, `??`, `replaceAll`, `structuredClone`, `Array.at`, `gap` en flexbox, `aspect-ratio` e `inset`.
- `public/js/compat.js` detecta navegadores incompatibles y muestra un error legible en lugar de pantalla en blanco.
- Si ocurre en Android TV, actualiza **Android System WebView** o instala Chrome/Firefox/TV Bro.

### Acceso remoto fuera de casa (opcional, apagado por defecto)
- Puedes usar `cloudflared tunnel --url http://localhost:8080` o `ngrok http 8080`.
- El servidor exige contraseña obligatoria en `settings.json` cuando detecta tráfico remoto o por túnel.

---

## Estructura del proyecto

- `server/`: servidor Express, WebSocket/long-polling, FFmpeg/FFprobe, biblioteca, progreso, subtítulos, seguridad y red.
- `public/`: interfaz web vanilla (`index.html`, `pantalla.html`, `conectar.html`, `diagnostico.html`), CSS, JS y `vendor/hls.min.js`.
- `data/`: archivos JSON persistentes (`settings.json`, `profiles.json`, `progress.json`, `userdata.json`, `devices.json`, `prepared.json`, `probe-cache.json`) con escritura atómica y respaldo `.bak`.
- `cache/`: HLS temporal (se limpia al iniciar y al cerrar), miniaturas, portadas, subtítulos convertidos y videos de «Preparar para TV».
- `logs/`: registros diarios del servidor.
- `scripts/test-media.js`: suite de pruebas `npm run test:media`.

## Fuera de alcance
- DRM (Widevine/PlayReady/FairPlay).
- Chromecast / AirPlay nativos (se usa `/pantalla` + control remoto web).
- Subtítulos de imagen (PGS / VobSub): se detectan y se muestran como no soportados.
- Cualquier modificación, movimiento o borrado de los archivos originales.
