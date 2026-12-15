const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");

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

  ipcMain.handle("dialog:openImageFile", async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender) || undefined;
    const result = await dialog.showOpenDialog(owner, {
      title: "画像ファイルを選択",
      properties: ["openFile"],
      filters: [
        { name: "画像ファイル", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] },
        { name: "すべてのファイル", extensions: ["*"] },
      ],
    });
    if (result.canceled || !result.filePaths.length) {
      return { canceled: true, dataUrl: "", fileName: "", filePath: "" };
    }
    const filePath = result.filePaths[0];
    const buffer = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mimeMap = {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".bmp": "image/bmp",
      ".gif": "image/gif",
    };
    const mime = mimeMap[ext] || "image/png";
    const dataUrl = `data:${mime};base64,${buffer.toString("base64")}`;
    return { canceled: false, dataUrl, fileName: path.basename(filePath), filePath };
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
