(() => {
  'use strict';

  // ---- Elements ----
  const screenSet = document.getElementById('screen-set');
  const screenRunning = document.getElementById('screen-running');
  const screenDone = document.getElementById('screen-done');
  const quickBtns = document.querySelectorAll('.quick-btn');
  const customInput = document.getElementById('custom-minutes');
  const endTimeEl = document.getElementById('end-time');
  const btnStart = document.getElementById('btn-start');
  const btnCancel = document.getElementById('btn-cancel');
  const btnReset = document.getElementById('btn-reset');
  const permissionBanner = document.getElementById('permission-banner');

  // ---- Push Backend Config ----
  const PUSH_BACKEND_URL = 'https://timeless-timer-push.nathan-t-guzman.workers.dev';
  const VAPID_PUBLIC_KEY = 'BGE4Le6DNKyb4ZsNBNd5w9y4-IQQ3a2EY69KL8eofF7YGdmS5iNO_PS2cGOQwyi3AMkhLkUrhaa21S9AsDYX9uQ';

  // ---- State ----
  let selectedMinutes = null;
  let targetTime = null;
  let checkInterval = null;
  let endTimeInterval = null;
  let audioCtx = null;
  let chimeBuffer = null;
  let wakeLock = null;
  let pushSubscription = null;
  let serverTimerEndpoint = null;

  // ---- Screens ----
  function showScreen(screen) {
    [screenSet, screenRunning, screenDone].forEach((s) => s.classList.remove('active'));
    screen.classList.add('active');
  }

  // ---- Duration Selection ----
  function selectDuration(minutes) {
    selectedMinutes = minutes;

    quickBtns.forEach((btn) => {
      btn.classList.toggle('selected', parseInt(btn.dataset.minutes, 10) === minutes);
    });

    // Clear custom input if a quick button was picked
    if ([5, 15, 25, 45, 60].includes(minutes)) {
      customInput.value = '';
    }

    btnStart.disabled = false;
    updateEndTimePreview();
  }

  quickBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectDuration(parseInt(btn.dataset.minutes, 10));
    });
  });

  customInput.addEventListener('input', () => {
    const val = parseInt(customInput.value, 10);
    quickBtns.forEach((b) => b.classList.remove('selected'));

    if (val > 0 && val <= 1440) {
      selectedMinutes = val;
      btnStart.disabled = false;
      updateEndTimePreview();
    } else {
      selectedMinutes = null;
      btnStart.disabled = true;
      endTimeEl.textContent = '';
    }
  });

  // ---- End Time Preview ----
  function updateEndTimePreview() {
    if (!selectedMinutes) {
      endTimeEl.textContent = '';
      return;
    }

    const done = new Date(Date.now() + selectedMinutes * 60000);
    const h = done.getHours();
    const m = done.getMinutes();
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 || 12;
    const mStr = m.toString().padStart(2, '0');
    endTimeEl.textContent = `Done at ${h12}:${mStr} ${ampm}`;
  }

  function startEndTimePreviewUpdater() {
    stopEndTimePreviewUpdater();
    updateEndTimePreview();
    endTimeInterval = setInterval(updateEndTimePreview, 10000);
  }

  function stopEndTimePreviewUpdater() {
    if (endTimeInterval) {
      clearInterval(endTimeInterval);
      endTimeInterval = null;
    }
  }

  // ---- Audio ----
  async function initAudio() {
    if (audioCtx) return;
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const resp = await fetch('./sounds/chime.mp3');
      const buf = await resp.arrayBuffer();
      chimeBuffer = await audioCtx.decodeAudioData(buf);
    } catch (e) {
      console.warn('Audio init failed:', e);
    }
  }

  function playChime() {
    if (!audioCtx || !chimeBuffer) return;
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
    const source = audioCtx.createBufferSource();
    source.buffer = chimeBuffer;
    source.connect(audioCtx.destination);
    source.start(0);
  }

  // ---- Wake Lock ----
  async function requestWakeLock() {
    if ('wakeLock' in navigator) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } catch (e) {
        // Wake lock not available or denied — that's fine
      }
    }
  }

  function releaseWakeLock() {
    if (wakeLock) {
      wakeLock.release();
      wakeLock = null;
    }
  }

  // ---- Notifications ----
  async function ensureNotificationPermission() {
    if (!('Notification' in window)) return 'unsupported';
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';

    const result = await Notification.requestPermission();
    return result;
  }

  function showNotification() {
    if ('Notification' in window && Notification.permission === 'granted') {
      if (navigator.serviceWorker) {
        navigator.serviceWorker.ready.then((registration) => {
          registration.showNotification('Timeless', {
            body: 'On to the next thing',
            icon: './icons/icon-192.png',
            badge: './icons/icon-192.png',
            tag: 'timeless-done',
            renotify: true
          });
        }).catch(() => {
          new Notification('Timeless', {
            body: 'On to the next thing',
            icon: './icons/icon-192.png'
          });
        });
      } else {
        new Notification('Timeless', {
          body: 'On to the next thing',
          icon: './icons/icon-192.png'
        });
      }
    }
  }

  function updatePermissionBanner(status) {
    if (status === 'denied') {
      permissionBanner.textContent =
        'Notifications are blocked. To receive alerts when your timer is done, enable notifications for this app in your device settings.';
      permissionBanner.classList.add('visible');
    } else if (status === 'unsupported') {
      permissionBanner.textContent =
        'Your browser doesn\u2019t support notifications. The timer will still work \u2014 just keep the app open.';
      permissionBanner.classList.add('visible');
    } else {
      permissionBanner.classList.remove('visible');
    }
  }

  // ---- Push Subscription ----
  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i++) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  async function subscribeToPush() {
    if (!('PushManager' in window) || !navigator.serviceWorker) return null;
    try {
      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        });
      }
      return subscription;
    } catch (err) {
      console.warn('Push subscription failed:', err);
      return null;
    }
  }

  async function registerServerTimer(subscription, targetTimeMs) {
    try {
      const response = await fetch(`${PUSH_BACKEND_URL}/timer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: subscription.toJSON(),
          targetTime: targetTimeMs,
        }),
      });
      if (response.ok) {
        serverTimerEndpoint = subscription.endpoint;
        localStorage.setItem('timeless_server_endpoint', subscription.endpoint);
        return true;
      }
      console.warn('Server timer registration failed:', response.status);
      return false;
    } catch (err) {
      console.warn('Server timer registration failed:', err);
      return false;
    }
  }

  async function cancelServerTimer() {
    if (!serverTimerEndpoint) return;
    try {
      await fetch(`${PUSH_BACKEND_URL}/timer`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: serverTimerEndpoint }),
      });
    } catch (err) {
      console.warn('Server timer cancellation failed:', err);
    }
    serverTimerEndpoint = null;
    localStorage.removeItem('timeless_server_endpoint');
  }

  // ---- Timer Logic ----
  async function startTimer() {
    const durationMs = selectedMinutes * 60 * 1000;
    targetTime = Date.now() + durationMs;
    localStorage.setItem('timeless_target', targetTime.toString());

    showScreen(screenRunning);
    stopEndTimePreviewUpdater();

    requestWakeLock();

    // Check every 15 seconds for timer completion (handles background throttling)
    checkInterval = setInterval(checkTimer, 15000);

    // Register server-side push timer (non-blocking fallback)
    try {
      const sub = await subscribeToPush();
      if (sub) {
        pushSubscription = sub;
        registerServerTimer(sub, targetTime);
      }
    } catch (e) {
      console.warn('Server push timer setup failed, using local fallback:', e);
    }
  }

  function checkTimer() {
    if (!targetTime) return;
    if (Date.now() >= targetTime) {
      timerComplete();
    }
  }

  function timerComplete() {
    clearInterval(checkInterval);
    checkInterval = null;
    targetTime = null;
    localStorage.removeItem('timeless_target');
    localStorage.removeItem('timeless_server_endpoint');
    serverTimerEndpoint = null;
    releaseWakeLock();

    showScreen(screenDone);
    playChime();
    showNotification();
  }

  function cancelTimer() {
    clearInterval(checkInterval);
    checkInterval = null;
    targetTime = null;
    localStorage.removeItem('timeless_target');
    releaseWakeLock();

    cancelServerTimer();

    showScreen(screenSet);
    startEndTimePreviewUpdater();
  }

  function resetToStart() {
    selectedMinutes = null;
    btnStart.disabled = true;
    quickBtns.forEach((b) => b.classList.remove('selected'));
    customInput.value = '';
    endTimeEl.textContent = '';
    permissionBanner.classList.remove('visible');

    showScreen(screenSet);
    startEndTimePreviewUpdater();
  }

  // ---- Visibility Change (catch up after phone sleep) ----
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && targetTime) {
      checkTimer();
    }
  });

  // ---- Resume timer on reload ----
  function tryResumeTimer() {
    const saved = localStorage.getItem('timeless_target');
    if (!saved) return false;

    const t = parseInt(saved, 10);
    if (isNaN(t)) return false;

    if (Date.now() >= t) {
      localStorage.removeItem('timeless_target');
      localStorage.removeItem('timeless_server_endpoint');
      showScreen(screenDone);
      playChime();
      showNotification();
      return true;
    }

    targetTime = t;
    serverTimerEndpoint = localStorage.getItem('timeless_server_endpoint');
    showScreen(screenRunning);
    requestWakeLock();
    checkInterval = setInterval(checkTimer, 15000);
    return true;
  }

  // ---- Event Handlers ----
  btnStart.addEventListener('click', async () => {
    if (!selectedMinutes) return;

    // Init audio on user gesture
    await initAudio();

    // Request notification permission on user gesture
    const permStatus = await ensureNotificationPermission();
    updatePermissionBanner(permStatus);

    await startTimer();
  });

  btnCancel.addEventListener('click', cancelTimer);
  btnReset.addEventListener('click', resetToStart);

  // ---- Init ----
  function init() {
    if (!tryResumeTimer()) {
      showScreen(screenSet);
      startEndTimePreviewUpdater();
    }
  }

  // ---- Service Worker Registration ----
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW registration failed:', err);
    });
  }

  init();
})();
