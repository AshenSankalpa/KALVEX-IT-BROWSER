// Optional: lock Windows after the till has had no input for a while. Off
// unless "idleLockMinutes" is set in terminal-security.json. Windows asks for
// its own password, so this app stores and checks no secret.

const CHECK_MS = 15000;
const MAX_MINUTES = 240;

function idleMinutes(value) {
  const minutes = Number(value);
  return Number.isFinite(minutes) && minutes >= 1 && minutes <= MAX_MINUTES ? minutes : 0;
}

function createIdleLock({ minutes, getIdleSeconds, lock }) {
  const limit = idleMinutes(minutes) * 60;
  let locked = false; // once per idle stretch

  function check() {
    if (!limit) return;
    const idle = getIdleSeconds();
    if (idle < limit) {
      locked = false;
    } else if (!locked) {
      locked = true;
      lock();
    }
  }

  function start() {
    if (!limit) return null;
    const timer = setInterval(check, CHECK_MS);
    if (timer.unref) timer.unref();
    return timer;
  }

  return { check, start };
}

module.exports = { createIdleLock, idleMinutes };
