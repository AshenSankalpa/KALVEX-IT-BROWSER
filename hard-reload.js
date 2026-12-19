// The POS header's Hard Refresh button (window.electronAPI.hardReload): a native
// cache-ignoring reload of the cashier window. Nothing stored on the terminal is
// cleared, and the customer display window stays as it is.

function registerHardReloadIpc(ipcMain, allowed) {
  ipcMain.handle('hard-reload', (event) => {
    // Rejecting makes the page fall back to its own refresh.
    if (!allowed(event)) throw new Error('Not allowed.');
    const contents = event.sender;
    // The cashier already confirmed; an unsaved-changes warning on the page
    // would otherwise cancel the reload without showing anything.
    const proceed = (unload) => unload.preventDefault();
    contents.once('will-prevent-unload', proceed);
    contents.once('did-finish-load', () => contents.removeListener('will-prevent-unload', proceed));
    contents.reloadIgnoringCache();
    return { success: true };
  });
}

module.exports = { registerHardReloadIpc };
