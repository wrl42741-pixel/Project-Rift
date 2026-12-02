const { app, BrowserWindow, shell, ipcMain, safeStorage, dialog } = require('electron');
const { execFile } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const { CLIENT_ID, REDIRECT_URI } = require('./discord-login');
const { saveSession, loadSession, clearSession } = require('./discord-session');

let win;
let loginServer;
let discordUser = null;
let restoringSession = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1280,
    minHeight: 800,
    title: 'Project PARADOX',
    autoHideMenuBar: true,
    backgroundColor: '#101010',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  win.setMenuBarVisibility(false);
  win.loadFile('launcher/index.html');
}

async function fetchDiscordUser(accessToken) {
  const response = await fetch('https://discord.com/api/users/@me', {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!response.ok) throw new Error('Discord session invalid');

  const user = await response.json();

  return {
    id: user.id,
    username: user.username,
    global_name: user.global_name || user.username,
    avatar: user.avatar || null
  };
}

async function restoreSession() {
  if (restoringSession) return restoringSession;

  restoringSession = (async () => {
    const saved = loadSession();
    if (!saved || !saved.refresh_token) return null;

    try {
      let accessToken = saved.access_token;

      if (!saved.expires_at || Date.now() >= saved.expires_at) {
        const body = new URLSearchParams({
          client_id: CLIENT_ID,
          grant_type: 'refresh_token',
          refresh_token: saved.refresh_token
        });

        const response = await fetch('https://discord.com/api/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body
        });

        const tokenData = await response.json();
        if (!response.ok) throw new Error('Refresh failed');

        saved.access_token = tokenData.access_token;
        saved.refresh_token = tokenData.refresh_token || saved.refresh_token;
        saved.expires_at = Date.now() + (tokenData.expires_in || 3600) * 1000;
        saveSession(saved);
        accessToken = saved.access_token;
      }

      discordUser = await fetchDiscordUser(accessToken);
      return discordUser;
    } catch {
      clearSession();
      discordUser = null;
      return null;
    }
  })();

  return restoringSession;
}

ipcMain.handle('discord-user-get', async () => {
  await restoreSession();
  return discordUser;
});

ipcMain.handle('discord-logout', () => {
  clearSession();
  discordUser = null;
  win?.webContents.send('discord-logout');
  return { success: true };
});

ipcMain.handle('discord-login-start', async () => {
  if (loginServer) throw new Error('התחברות כבר בתהליך.');

  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');

  return new Promise((resolve, reject) => {
    loginServer = http.createServer(async (req, res) => {
      const url = new URL(req.url, REDIRECT_URI);

      if (url.pathname !== '/callback') {
        res.writeHead(404).end('Not found');
        return;
      }

      if (url.searchParams.get('state') !== state) {
        res.writeHead(400).end('Invalid state');
        loginServer.close();
        loginServer = null;
        reject(new Error('בדיקת האבטחה נכשלה.'));
        return;
      }

      const code = url.searchParams.get('code');
      if (!code) {
        res.writeHead(400).end('Missing code');
        loginServer.close();
        loginServer = null;
        reject(new Error('לא התקבל קוד מדיסקורד.'));
        return;
      }

      try {
        const body = new URLSearchParams({
          client_id: CLIENT_ID,
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT_URI,
          code_verifier: verifier
        });

        const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body
        });

        const tokenData = await tokenResponse.json();
        if (!tokenResponse.ok) throw new Error('Discord token exchange failed.');

        const user = await fetchDiscordUser(tokenData.access_token);

        const session = {
          access_token: tokenData.access_token,
          refresh_token: tokenData.refresh_token,
          expires_at: Date.now() + (tokenData.expires_in || 3600) * 1000
        };

        if (session.refresh_token) {
          saveSession(session);
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h2>Discord connected! You can return to Project PARADOX.</h2>');

        discordUser = user;
        win?.webContents.send('discord-login-success', discordUser);

        resolve({ started: true });
      } catch (error) {
        res.writeHead(500).end('Discord login failed. Return to the app and try again.');
        win?.webContents.send('discord-login-error', 'ההתחברות לדיסקורד נכשלה. נסה שוב.');
        reject(error);
      } finally {
        if (loginServer) loginServer.close();
        loginServer = null;
      }
    });

    loginServer.once('error', () => {
      loginServer = null;
      reject(new Error('לא ניתן לפתוח את כתובת ההתחברות המקומית.'));
    });

    loginServer.listen(42813, '127.0.0.1', async () => {
      const params = new URLSearchParams({
        client_id: CLIENT_ID,
        response_type: 'code',
        redirect_uri: REDIRECT_URI,
        scope: 'identify',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state
      });

      try {
        await shell.openExternal(`https://discord.com/oauth2/authorize?${params}`);
      } catch {
        if (loginServer) loginServer.close();
        loginServer = null;
        reject(new Error('לא ניתן לפתוח את הדפדפן.'));
      }
    });
  });
});


ipcMain.handle("select-build-folder", async () => {
  const result = await dialog.showOpenDialog(win, {
    title: "בחר את תיקיית הבילד של Chapter 3 Season 4 (FortForge)",
    properties: ["openDirectory"]
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle("launch-fortnite", async (_event, buildPath, username) => {
  const fsSync = require("fs");
  const { spawn } = require("child_process");
  const win64 = path.join(buildPath, "FortniteGame", "Binaries", "Win64");
  const gameExe = path.join(win64, "FortniteClient-Win64-Shipping.exe");

  if (!fsSync.existsSync(gameExe)) {
    throw new Error("לא נמצא FortniteClient-Win64-Shipping.exe בתיקייה שבחרת!");
  }

  // 1. הפעלה מושהית (Suspended) של תהליכי Anti-Cheat דרך PowerShell כדי למנוע חסימת EAC
  const acExes = [
    "FortniteLauncher.exe",
    "FortniteClient-Win64-Shipping_BE.exe",
    "FortniteClient-Win64-Shipping_EAC.exe",
    "FortniteClient-Win64-Shipping_EAC_EOS.exe"
  ];

  for (const exe of acExes) {
    const fullAcPath = path.join(win64, exe);
    if (fsSync.existsSync(fullAcPath)) {
      spawn("powershell", [
        "-NoProfile", "-Command",
        `$p = Start-Process -FilePath "${fullAcPath}" -PassThru; Suspend-Process -Id $p.Id -ErrorAction SilentlyContinue`
      ], { windowsHide: true });
    }
  }

  const args = [
    "-epicapp=Fortnite",
    "-epicenv=Prod",
    "-epiclocale=en-us",
    "-epicportal",
    "-noeac",
    "-fromfl=be",
    "-fltoken=h1cdhchd10150221h130eB56",
    "-skippatchcheck",
    `-AUTH_LOGIN=${username}@paradox.com`,
    "-AUTH_PASSWORD=unused",
    "-AUTH_TYPE=epic"
  ];

  // 2. הפעלת המשחק
  const psCmd = `
    $exes = @("FortniteLauncher.exe", "FortniteClient-Win64-Shipping_BE.exe", "FortniteClient-Win64-Shipping_EAC.exe", "FortniteClient-Win64-Shipping_EAC_EOS.exe");
    foreach ($e in $exes) {
      $p = Join-Path "${win64}" $e;
      if (Test-Path $p) {
        $proc = Start-Process -FilePath $p -PassThru -WindowStyle Hidden;
        Start-Sleep -Milliseconds 150;
        $sig = "[DllImport(\"ntdll.dll\")] public static extern int NtSuspendProcess(IntPtr h);";
        $nt = Add-Type -MemberDefinition $sig -Name "NtSuspend" -Namespace "Win32" -PassThru;
        $nt::NtSuspendProcess($proc.Handle) | Out-Null;
      }
    }
  `;
  spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psCmd], { windowsHide: true });
  await new Promise(r => setTimeout(r, 800));
  const game = execFile(gameExe, args, { cwd: win64 });

  // 3. הזרקת DLL (Cobalt.dll או Starfall.dll) אם קיים בתיקיית הלאנצר או בתיקיית Win64
  const injectorExe = path.join(__dirname, "Injector.exe");
  const dllCandidates = [
    path.join(__dirname, "Cobalt.dll"),
    path.join(__dirname, "Starfall.dll"),
    path.join(win64, "Cobalt.dll"),
    path.join(win64, "Starfall.dll")
  ];
  const foundDll = dllCandidates.find(p => fsSync.existsSync(p));

  if (game.pid && fsSync.existsSync(injectorExe) && foundDll) {
    setTimeout(() => {
      execFile(injectorExe, [game.pid.toString(), foundDll]);
    }, 2000);
  }

  return { launched: true, pid: game.pid };
});


ipcMain.handle("open-build-folder", async (_event, buildPath) => {
  if (!buildPath) throw new Error("לא נבחרה תיקיית משחק עדיין");
  await shell.openPath(buildPath);
  return true;
});

ipcMain.handle("host-server", async (_event, buildPath) => {
  const fsSync = require("fs");
  const serverBat = path.join(__dirname, "start-server.bat");
  if (fsSync.existsSync(serverBat)) {
    shell.openPath(serverBat);
    return "השרת הופעל!";
  }
  throw new Error("לא נמצא קובץ שרת (start-server.bat) בתיקיית הלאנצר.");
});

app.whenReady().then(createWindow);
