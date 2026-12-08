(function () {
  'use strict';

  if (window.__shivAdSkipperLoaded) return;
  if (location.hostname !== 'youtube.com' && !location.hostname.endsWith('.youtube.com')) return;
  window.__shivAdSkipperLoaded = true;

  function runAdSkip() {
    var skipButton = document.querySelector(
      '.ytp-ad-skip-button, .ytp-ad-skip-button-modern, button.ytp-ad-skip-button, .ytp-skip-ad-button'
    );
    if (skipButton) skipButton.click();

    var video = document.querySelector('#movie_player video');
    var adIndicator = document.querySelector('.ad-showing, .ytp-ad-player-overlay');
    if (video && adIndicator && Number.isFinite(video.duration) && video.duration > video.currentTime) {
      video.currentTime = video.duration;
    }

    document.querySelectorAll(
      '.ytp-ad-module, .video-ads, ytd-ad-slot-renderer, #player-ads, ' +
      '.ytp-ad-overlay-container, ytd-companion-slot-renderer'
    ).forEach(function (element) {
      if (element.style.display !== 'none') element.style.display = 'none';
    });
  }

  var scheduled = false;
  var observer = new MutationObserver(function () {
    if (scheduled) return;
    scheduled = true;
    setTimeout(function () {
      scheduled = false;
      runAdSkip();
    }, 350);
  });

  function start() {
    if (!document.body) {
      setTimeout(start, 100);
      return;
    }
    observer.observe(document.body, { childList: true, subtree: true });
    runAdSkip();
    setInterval(runAdSkip, 2500);
  }

  start();
})();
