/**
 * Lightweight Adobe CEP CSInterface wrapper compatible with CEP 11 / CEP 12.
 * Provides safe fallback when running outside Premiere Pro (browser preview).
 */
(function (global) {
  'use strict';

  var SystemPath = {
    USER_DATA: 'userData',
    COMMON_FILES: 'commonFiles',
    MY_DOCUMENTS: 'myDocuments',
    APPLICATION: 'application',
    EXTENSION: 'extension',
    HOST_APPLICATION: 'hostApplication'
  };

  function CSInterface() {}

  CSInterface.prototype.isCEP = function () {
    return typeof global.__adobe_cep__ !== 'undefined';
  };

  CSInterface.prototype.getHostEnvironment = function () {
    if (!this.isCEP()) {
      return null;
    }
    try {
      return JSON.parse(global.__adobe_cep__.getHostEnvironment());
    } catch (err) {
      return null;
    }
  };

  CSInterface.prototype.getSystemPath = function (pathType) {
    if (!this.isCEP()) {
      return '';
    }
    var rawPath = decodeURI(global.__adobe_cep__.getSystemPath(pathType));
    if (rawPath.indexOf('file://') === 0) {
      rawPath = rawPath.slice(7);
    }
    return rawPath;
  };

  CSInterface.prototype.evalScript = function (script, callback) {
    if (!this.isCEP()) {
      if (typeof callback === 'function') {
        callback(JSON.stringify({ ok: false, previewMode: true, message: 'Running outside Adobe Premiere Pro' }));
      }
      return;
    }
    var cb = typeof callback === 'function' ? callback : function () {};
    global.__adobe_cep__.evalScript(script, cb);
  };

  CSInterface.prototype.addEventListener = function (type, listener, obj) {
    if (!this.isCEP()) {
      return;
    }
    global.__adobe_cep__.addEventListener(type, listener, obj);
  };

  CSInterface.prototype.removeEventListener = function (type, listener, obj) {
    if (!this.isCEP()) {
      return;
    }
    global.__adobe_cep__.removeEventListener(type, listener, obj);
  };

  CSInterface.prototype.registerKeyEventsInterest = function (keyEventsInterest) {
    if (!this.isCEP() || !global.__adobe_cep__.registerKeyEventsInterest) {
      return;
    }
    return global.__adobe_cep__.registerKeyEventsInterest(keyEventsInterest);
  };

  CSInterface.prototype.openURLInDefaultBrowser = function (url) {
    if (typeof global.cep !== 'undefined' && global.cep.util && global.cep.util.openURLInDefaultBrowser) {
      global.cep.util.openURLInDefaultBrowser(url);
      return;
    }
    if (typeof require === 'function') {
      try {
        var execFile = require('child_process').execFile;
        execFile('open', [url]);
        return;
      } catch (_) {}
    }
    global.open(url, '_blank');
  };

  CSInterface.THEME_COLOR_CHANGED_EVENT = 'com.adobe.csxs.events.ThemeColorChanged';

  global.SystemPath = SystemPath;
  global.CSInterface = CSInterface;
})(window);
