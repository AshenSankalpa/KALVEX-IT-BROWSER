// The installed app has no developer tools and no remote debugging. A build run
// from source (npm start, the tests) is left alone.

const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe'];

function lockProduction(app) {
  if (!app.isPackaged) return false;
  if (DEBUG_SWITCHES.some((name) => app.commandLine.hasSwitch(name))) {
    console.error('[Security] started with remote debugging; closing');
    app.exit(1);
    return true;
  }
  app.on('web-contents-created', (event, contents) => {
    contents.on('devtools-opened', () => contents.closeDevTools());
    contents.on('will-attach-webview', (attach) => attach.preventDefault());
  });
  return false;
}

module.exports = { lockProduction, DEBUG_SWITCHES };
