import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const memoryStorage = () => {
  const data = new Map();
  return {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k),
    clear: () => data.clear(),
  };
};
beforeEach(() => {
  globalThis.localStorage = memoryStorage();
  globalThis.sessionStorage = memoryStorage();
});

const { appLocked, appLockMode, appLockEnabled, disableAppLock, markAppUnlocked } = await import('../frontend/js/app-lock.js');
const {
  deviceSignInLocked, sealDeviceSignIn, needsPassword, isLoggedIn, canUnlockDeviceSignIn,
} = await import('../frontend/js/ta-client.js');

// An encrypted device sign-in record, as device-sign-in.js would save it.
const record = { version: 1, student: '111', id: 'pk1', generation: 'g1', salt: 's', box: { key: 'k', iv: 'i', data: 'd' } };

test('app lock is off by default and never locks demo mode', () => {
  localStorage.setItem('ta_student_number', '111');
  localStorage.setItem('ta_cred', 'v1.box');
  assert.equal(appLockMode(), '');
  assert.equal(appLocked(), false);
  localStorage.setItem('ta_demo_mode', '1');
  localStorage.setItem('ta_app_lock', JSON.stringify({ version: 1, student: '111', id: 'x' }));
  assert.equal(appLocked(), false, 'demo is never locked');
});

test('encrypted lock: a fresh tab is locked; the unlocked copy opens it; sealing locks it again', () => {
  localStorage.setItem('ta_student_number', '111');
  localStorage.setItem('ta_device_signin', JSON.stringify(record));
  assert.equal(appLockMode(), 'encrypted');
  assert.equal(deviceSignInLocked(), true, 'no unlocked copy in this tab yet');
  assert.equal(appLocked(), true);
  assert.equal(isLoggedIn(), false, 'nothing usable without unlocking');

  sessionStorage.setItem('ta_device_signin_unlocked', 'pk1:g1:v1.box');
  assert.equal(appLocked(), false);
  assert.equal(isLoggedIn(), true);

  assert.equal(sealDeviceSignIn(), true);
  assert.equal(sessionStorage.getItem('ta_device_signin_unlocked'), null, 'unlocked copy forgotten');
  assert.notEqual(JSON.parse(localStorage.getItem('ta_device_signin')).generation, 'g1', 'generation rotated');
  assert.ok(JSON.parse(localStorage.getItem('ta_device_signin')).box, 'the encrypted box stays on the device');
  assert.equal(appLocked(), true);
  assert.equal(needsPassword(), false, 'sealing is a lock, not an expired login');
});

test('an expired saved login goes to the password, not the lock screen', () => {
  localStorage.setItem('ta_student_number', '111');
  localStorage.setItem('ta_device_signin', JSON.stringify(record));
  localStorage.setItem('ta_device_signin_expired', '111');
  assert.equal(needsPassword(), true);
  assert.equal(canUnlockDeviceSignIn(), false);
  assert.equal(appLocked(), false, 'app.html sends them to sign in with the password instead');
});

test('check lock (no encryption): locked until this tab passes the device check', () => {
  localStorage.setItem('ta_student_number', '111');
  localStorage.setItem('ta_cred', 'v1.box');
  localStorage.setItem('ta_app_lock', JSON.stringify({ version: 1, student: '111', id: 'pk2' }));
  assert.equal(appLockMode(), 'check');
  assert.equal(appLocked(), true);
  markAppUnlocked();
  assert.equal(appLocked(), false, 'a password sign-in counts as unlocking');
  disableAppLock();
  assert.equal(appLockEnabled(), false);
  assert.equal(localStorage.getItem('ta_app_lock'), null);
});

test("another student's check lock is ignored and cleared at sign-in", () => {
  localStorage.setItem('ta_student_number', '222');
  localStorage.setItem('ta_cred', 'v1.box');
  localStorage.setItem('ta_app_lock', JSON.stringify({ version: 1, student: '111', id: 'pk2' }));
  assert.equal(appLocked(), false);
  markAppUnlocked();
  assert.equal(localStorage.getItem('ta_app_lock'), null);
});

test('a shared computer never shows the app lock', async () => {
  const { setSharedDevice } = await import('../frontend/js/device-store.js');
  localStorage.setItem('ta_student_number', '111');
  localStorage.setItem('ta_app_lock', JSON.stringify({ version: 1, student: '111', id: 'pk2' }));
  setSharedDevice(true);
  try {
    assert.equal(appLockMode(), '');
    assert.equal(appLocked(), false);
  } finally { setSharedDevice(false); }
});
