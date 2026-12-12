(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('child_process'));
  } else {
    root.SwiftEditClipboardBridge = factory(null);
  }
})(typeof window !== 'undefined' ? window : globalThis, function (nodeCp) {
  'use strict';

  function getCp() {
    if (nodeCp) return nodeCp;
    if (typeof window !== 'undefined' && window.cep_node && window.cep_node.require) {
      return window.cep_node.require('child_process');
    }
    return null;
  }

  function runProc(cmd, args, timeoutMs) {
    return new Promise(function (resolve) {
      var cp = getCp();
      if (!cp) {
        resolve({ ok: false, error: 'Node child_process is unavailable.' });
        return;
      }
      cp.execFile(cmd, args, { timeout: timeoutMs || 8000, windowsHide: true }, function (err, stdout, stderr) {
        if (err) {
          var msg = String(stderr || err.message || err || '').trim();
          var needsAccessibility = /1719|1002|assistive|accessibility/i.test(msg);
          resolve({
            ok: false,
            needsAccessibility: needsAccessibility,
            error: needsAccessibility
              ? 'Cần cấp quyền Accessibility (Trợ năng) cho Premiere Pro / osascript trong System Settings > Privacy & Security > Accessibility.'
              : (msg || 'Native command failed')
          });
          return;
        }
        resolve({ ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
    });
  }

  function buildMacPremiereScript(actionLines) {
    return [
      'tell application "System Events"',
      '  set pList to (every process whose name starts with "Adobe Premiere Pro")',
      '  if (count of pList) is 0 then error "Premiere Pro is not running."',
      '  set prProc to item 1 of pList',
      '  set frontmost of prProc to true',
      '  tell prProc',
      actionLines,
      '  end tell',
      'end tell'
    ].join('\n');
  }

  function buildWinSendKeysScript(keysSequence) {
    return [
      '$wshell = New-Object -ComObject WScript.Shell;',
      '$procs = Get-Process | Where-Object { $_.ProcessName -like "*Premiere*" -and $_.MainWindowHandle -ne 0 };',
      'if ($procs) { $wshell.AppActivate($procs[0].Id) | Out-Null; Start-Sleep -Milliseconds 60 };',
      keysSequence
    ].join(' ');
  }

  async function focusAndCopy(platformOverride) {
    var plat = platformOverride || (typeof process !== 'undefined' ? process.platform : 'darwin');
    if (plat === 'darwin') {
      var script = buildMacPremiereScript([
        '    keystroke "3" using {shift down}',
        '    delay 0.08',
        '    try',
        '      click (first menu item of menu "Edit" of menu bar 1 whose name starts with "Copy")',
        '    on error',
        '      keystroke "c" using {command down}',
        '    end try',
        '    delay 0.08'
      ].join('\n'));
      return runProc('osascript', ['-e', script]);
    }
    if (plat === 'win32') {
      var ps = buildWinSendKeysScript(
        '$wshell.SendKeys("+3"); Start-Sleep -Milliseconds 90; $wshell.SendKeys("^c"); Start-Sleep -Milliseconds 90;'
      );
      return runProc('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps]);
    }
    return { ok: false, error: 'Unsupported platform: ' + plat };
  }

  async function focusAndPaste(platformOverride) {
    var plat = platformOverride || (typeof process !== 'undefined' ? process.platform : 'darwin');
    if (plat === 'darwin') {
      var script = buildMacPremiereScript([
        '    keystroke "3" using {shift down}',
        '    delay 0.08',
        '    try',
        '      click (first menu item of menu "Edit" of menu bar 1 whose name is "Paste")',
        '    on error',
        '      keystroke "v" using {command down}',
        '    end try',
        '    delay 0.1'
      ].join('\n'));
      return runProc('osascript', ['-e', script]);
    }
    if (plat === 'win32') {
      var ps = buildWinSendKeysScript(
        '$wshell.SendKeys("+3"); Start-Sleep -Milliseconds 90; $wshell.SendKeys("^v"); Start-Sleep -Milliseconds 110;'
      );
      return runProc('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps]);
    }
    return { ok: false, error: 'Unsupported platform: ' + plat };
  }

  async function focusAndPasteAttributes(platformOverride) {
    var plat = platformOverride || (typeof process !== 'undefined' ? process.platform : 'darwin');
    if (plat === 'darwin') {
      var script = buildMacPremiereScript([
        '    keystroke "3" using {shift down}',
        '    delay 0.08',
        '    try',
        '      click (first menu item of menu "Edit" of menu bar 1 whose name starts with "Paste Attributes")',
        '    on error',
        '      keystroke "v" using {command down, option down}',
        '    end try',
        '    delay 0.24',
        '    key code 36',
        '    delay 0.12'
      ].join('\n'));
      return runProc('osascript', ['-e', script]);
    }
    if (plat === 'win32') {
      var ps = buildWinSendKeysScript(
        '$wshell.SendKeys("+3"); Start-Sleep -Milliseconds 90; $wshell.SendKeys("^%v"); Start-Sleep -Milliseconds 260; $wshell.SendKeys("{ENTER}"); Start-Sleep -Milliseconds 120;'
      );
      return runProc('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps]);
    }
    return { ok: false, error: 'Unsupported platform: ' + plat };
  }

  return {
    focusAndCopy: focusAndCopy,
    focusAndPaste: focusAndPaste,
    focusAndPasteAttributes: focusAndPasteAttributes,
    buildMacPremiereScript: buildMacPremiereScript,
    buildWinSendKeysScript: buildWinSendKeysScript
  };
});
