// A small record of crashes, hangs and locks in app-events.log. Event names and
// codes only: never page addresses, print content or account details.

const fs = require('fs');
const path = require('path');
const { appendKickLog } = require('./drawer-kick'); // appends one line, rotating at 200 KB

function formatEvent(name, fields = {}, at = new Date()) {
  const extra = Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return [at.toISOString(), name, ...extra].join(' ');
}

function logAppEvent(app, name, fields) {
  try {
    appendKickLog(path.join(app.getPath('userData'), 'app-events.log'), formatEvent(name, fields), fs);
  } catch (err) { /* logging must never stop the till */ }
}

module.exports = { logAppEvent, formatEvent };
