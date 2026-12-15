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
      cp.execFile(cmd, args, { timeout: timeoutMs || 10000, windowsHide: true }, function (err, stdout, stderr) {
        if (err) {
          var msg = String(stderr || err.message || err || '').trim();
          var needsAccessibility = /1719|1002|assistive|accessibility|not allowed/i.test(msg);
          var menuDisabled = /MENU_DISABLED/i.test(msg);
          resolve({
            ok: false,
            needsAccessibility: needsAccessibility,
            menuDisabled: menuDisabled,
            error: needsAccessibility
              ? 'Cần cấp quyền Accessibility (Trợ năng) cho Premiere Pro / osascript trong System Settings > Privacy & Security > Accessibility.'
              : (menuDisabled
                ? 'Menu Copy / Paste Attributes đang bị mờ (Timeline chưa được focus hoặc chưa chọn clip).'
                : (msg || 'Native command failed'))
          });
          return;
        }
        resolve({ ok: true, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() });
      });
    });
  }

  // Note: key code commands MUST run at System Events level (outside "tell prProc"),
  // and Shift+3 uses physical key code 20 (NOT keystroke "3" which types "#").
  function buildMacPremiereScript(bodyLines) {
    return [
      'tell application "System Events"',
      '  set pList to (every process whose name starts with "Adobe Premiere Pro")',
      '  if (count of pList) is 0 then error "Premiere Pro is not running."',
      '  set prProc to item 1 of pList',
      '  set frontmost of prProc to true',
      '  delay 0.06',
      bodyLines,
      'end tell'
    ].join('\n');
  }

  function buildMacFocusTimelineBlock() {
    return [
      '  -- Focus Timeline panel via Shift+3 (physical key code 20) and fallback Window > Timelines menu',
      '  key code 20 using {shift down}',
      '  delay 0.12'
    ].join('\n');
  }

  function buildWinSendKeysScript(keysSequence) {
    return [
      '$wshell = New-Object -ComObject WScript.Shell;',
      '$procs = Get-Process | Where-Object { $_.ProcessName -like "*Premiere*" -and $_.MainWindowHandle -ne 0 };',
      'if ($procs) { $wshell.AppActivate($procs[0].Id) | Out-Null; Start-Sleep -Milliseconds 80 };',
      keysSequence
    ].join(' ');
  }

  async function focusAndCopy(platformOverride) {
    var plat = platformOverride || (typeof process !== 'undefined' ? process.platform : 'darwin');
    if (plat === 'darwin') {
      var script = buildMacPremiereScript([
        buildMacFocusTimelineBlock(),
        '  set didCopy to false',
        '  tell prProc',
        '    try',
        '      set editMenu to menu 1 of menu bar item "Edit" of menu bar 1',
        '      set copyItem to first menu item of editMenu whose name is "Copy"',
        '      if enabled of copyItem is true then',
        '        click copyItem',
        '        set didCopy to true',
        '      end if',
        '    end try',
        '  end tell',
        '  if didCopy is false then',
        '    -- Retry focusing Timeline via Window > Timelines then Cmd+C (key code 8)',
        '    tell prProc',
        '      try',
        '        set winMenu to menu 1 of menu bar item "Window" of menu bar 1',
        '        set tlItem to first menu item of winMenu whose name starts with "Timeline"',
        '        click tlItem',
        '      end try',
        '    end tell',
        '    delay 0.14',
        '    key code 20 using {shift down}',
        '    delay 0.12',
        '    tell prProc',
        '      try',
        '        set editMenu2 to menu 1 of menu bar item "Edit" of menu bar 1',
        '        set copyItem2 to first menu item of editMenu2 whose name is "Copy"',
        '        if enabled of copyItem2 is true then',
        '          click copyItem2',
        '          set didCopy to true',
        '        end if',
        '      end try',
        '    end tell',
        '  end if',
        '  if didCopy is false then',
        '    key code 8 using {command down}',
        '  end if',
        '  delay 0.12',
        '  return "COPIED"'
      ].join('\n'));
      return runProc('osascript', ['-e', script]);
    }
    if (plat === 'win32') {
      var ps = buildWinSendKeysScript(
        '$wshell.SendKeys("+3"); Start-Sleep -Milliseconds 110; $wshell.SendKeys("^c"); Start-Sleep -Milliseconds 120;'
      );
      return runProc('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps]);
    }
    return { ok: false, error: 'Unsupported platform: ' + plat };
  }

  async function focusAndPaste(platformOverride) {
    var plat = platformOverride || (typeof process !== 'undefined' ? process.platform : 'darwin');
    if (plat === 'darwin') {
      var script = buildMacPremiereScript([
        buildMacFocusTimelineBlock(),
        '  set didPaste to false',
        '  tell prProc',
        '    try',
        '      set editMenu to menu 1 of menu bar item "Edit" of menu bar 1',
        '      set pasteItem to first menu item of editMenu whose name is "Paste"',
        '      if enabled of pasteItem is true then',
        '        click pasteItem',
        '        set didPaste to true',
        '      end if',
        '    end try',
        '  end tell',
        '  if didPaste is false then',
        '    key code 9 using {command down}',
        '  end if',
        '  delay 0.16',
        '  return "PASTED"'
      ].join('\n'));
      return runProc('osascript', ['-e', script]);
    }
    if (plat === 'win32') {
      var ps = buildWinSendKeysScript(
        '$wshell.SendKeys("+3"); Start-Sleep -Milliseconds 110; $wshell.SendKeys("^v"); Start-Sleep -Milliseconds 160;'
      );
      return runProc('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps]);
    }
    return { ok: false, error: 'Unsupported platform: ' + plat };
  }

  async function focusAndPasteAttributes(platformOverride) {
    var plat = platformOverride || (typeof process !== 'undefined' ? process.platform : 'darwin');
    if (plat === 'darwin') {
      var script = buildMacPremiereScript([
        buildMacFocusTimelineBlock(),
        '  set openedDialog to false',
        '  tell prProc',
        '    try',
        '      set editMenu to menu 1 of menu bar item "Edit" of menu bar 1',
        '      set paItem to first menu item of editMenu whose name starts with "Paste Attributes"',
        '      if enabled of paItem is true then',
        '        click paItem',
        '        set openedDialog to true',
        '      end if',
        '    end try',
        '  end tell',
        '  if openedDialog is false then',
        '    key code 20 using {shift down}',
        '    delay 0.14',
        '    tell prProc',
        '      try',
        '        set editMenu2 to menu 1 of menu bar item "Edit" of menu bar 1',
        '        set paItem2 to first menu item of editMenu2 whose name starts with "Paste Attributes"',
        '        if enabled of paItem2 is true then',
        '          click paItem2',
        '          set openedDialog to true',
        '        end if',
        '      end try',
        '    end tell',
        '  end if',
        '  if openedDialog is false then',
        '    error "MENU_DISABLED: Paste Attributes menu item is disabled"',
        '  end if',
        '  -- Wait dynamically for Paste Attributes modal dialog and click OK (or press Return)',
        '  set confirmed to false',
        '  repeat 18 times',
        '    delay 0.05',
        '    tell prProc',
        '      try',
        '        if exists (first window whose name contains "Paste Attributes") then',
        '          set paWin to first window whose name contains "Paste Attributes"',
        '          try',
        '            click button "OK" of paWin',
        '            set confirmed to true',
        '          on error',
        '            set confirmed to false',
        '          end try',
        '        end if',
        '      end try',
        '    end tell',
        '    if confirmed is true then exit repeat',
        '  end repeat',
        '  if confirmed is false then',
        '    key code 36',
        '  end if',
        '  delay 0.16',
        '  return "PASTED_ATTRIBUTES"'
      ].join('\n'));
      return runProc('osascript', ['-e', script], 12000);
    }
    if (plat === 'win32') {
      var ps = buildWinSendKeysScript(
        '$wshell.SendKeys("+3"); Start-Sleep -Milliseconds 110; $wshell.SendKeys("^%v"); Start-Sleep -Milliseconds 300; $wshell.SendKeys("{ENTER}"); Start-Sleep -Milliseconds 160;'
      );
      return runProc('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], 12000);
    }
    return { ok: false, error: 'Unsupported platform: ' + plat };
  }

  async function checkAutomationHealth(platformOverride) {
    var plat = platformOverride || (typeof process !== 'undefined' ? process.platform : 'darwin');
    if (plat === 'darwin') {
      var script = buildMacPremiereScript([
        '  tell prProc',
        '    set editMenu to menu 1 of menu bar item "Edit" of menu bar 1',
        '    set copyItem to first menu item of editMenu whose name is "Copy"',
        '    set paItem to first menu item of editMenu whose name starts with "Paste Attributes"',
        '    return "OK|copy=" & (enabled of copyItem) & "|pa=" & (enabled of paItem)',
        '  end tell'
      ].join('\n'));
      return runProc('osascript', ['-e', script], 6000);
    }
    if (plat === 'win32') {
      var ps = buildWinSendKeysScript('Write-Output "OK|win=true"');
      return runProc('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], 6000);
    }
    return { ok: false, error: 'Unsupported platform: ' + plat };
  }

  return {
    focusAndCopy: focusAndCopy,
    focusAndPaste: focusAndPaste,
    focusAndPasteAttributes: focusAndPasteAttributes,
    checkAutomationHealth: checkAutomationHealth,
    buildMacPremiereScript: buildMacPremiereScript,
    buildWinSendKeysScript: buildWinSendKeysScript
  };
});
