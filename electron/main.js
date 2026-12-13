const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");

function decodePointsBuffer(buffer) {
  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true });
    return utf8.decode(buffer).replace(/^\uFEFF/, "");
  } catch {
    const sjis = new TextDecoder("shift_jis");
    return sjis.decode(buffer);
  }
}

function createWindow() {
  const iconPath = path.join(
    __dirname,
    "..",
    "assets",
    process.platform === "win32" ? "icon.ico" : "icon.png",
  );
  const win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 880,
    minHeight: 580,
    title: "1本数式 塗り絵関数ジェネレーター",
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, "..", "src", "index.html"));
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  if (process.platform === "darwin" && app.dock) {
    app.dock.setIcon(path.join(__dirname, "..", "assets", "icon.png"));
  }

  ipcMain.handle("dialog:openFile", async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender) || undefined;
    const result = await dialog.showOpenDialog(owner, {
      title: "座標ファイルを選択",
      properties: ["openFile"],
      filters: [
        { name: "座標ファイル", extensions: ["csv", "txt", "json", "tsv", "py"] },
        { name: "すべてのファイル", extensions: ["*"] },
      ],
    });
    if (result.canceled || !result.filePaths.length) {
      return { canceled: true, content: "", filePath: "" };
    }
    const filePath = result.filePaths[0];
    const buffer = await fs.readFile(filePath);
    const content = decodePointsBuffer(buffer);
    return { canceled: false, content, filePath };
  });

  ipcMain.handle("clipboard:writeText", (_event, text) => {
    clipboard.writeText(String(text ?? ""));
    return true;
  });

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
