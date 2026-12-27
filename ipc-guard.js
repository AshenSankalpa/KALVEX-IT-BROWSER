// Every privileged IPC channel answers only the POS site. The few window and
// update controls also answer our own "reconnecting" page in the cashier
// window, so the drawer buttons keep working while the POS is unreachable.

const RECOVERY_CHANNELS = new Set([
  'toggle-kiosk', 'is-kiosk', 'minimize-window', 'maximize-window', 'close-window',
  'update-check', 'update-download', 'update-install', 'update-get-state'
]);

function guardIpc(ipcMain, { appUrl, recoveryScheme, getMainWindow }) {
  const origin = new URL(appUrl).origin;

  function allowed(channel, event) {
    try {
      const frame = event.senderFrame;
      if (frame !== event.sender.mainFrame) return false; // never an embedded frame
      const url = new URL(frame.url);
      if (url.origin === origin) return true;
      return RECOVERY_CHANNELS.has(channel) &&
        url.protocol === `${recoveryScheme}:` &&
        event.sender === getMainWindow()?.webContents;
    } catch (err) {
      return false; // the frame is gone, or has no usable address
    }
  }

  const refuse = (channel) => console.warn(`[IPC] refused "${channel}" from a page that is not the POS`);

  return {
    handle(channel, run) {
      ipcMain.handle(channel, (event, ...args) => {
        if (allowed(channel, event)) return run(event, ...args);
        refuse(channel);
        return { success: false, error: 'Not allowed.' };
      });
    },
    on(channel, run) {
      ipcMain.on(channel, (event, ...args) => {
        if (allowed(channel, event)) run(event, ...args);
        else refuse(channel);
      });
    },
    removeHandler: (channel) => ipcMain.removeHandler(channel)
  };
}

module.exports = { guardIpc, RECOVERY_CHANNELS };
