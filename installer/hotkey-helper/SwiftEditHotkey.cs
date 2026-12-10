using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace SwiftEditHotkey
{
    public class HotkeyBinding
    {
        public string id { get; set; }
        public string combo { get; set; }
        public int winVk { get; set; }
        public int winMods { get; set; }
    }

    public class BridgeConfig
    {
        public int port { get; set; }
    }

    public class HotkeyWindow : NativeWindow, IDisposable
    {
        private const int WM_HOTKEY = 0x0312;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        private readonly string appDir;
        private readonly string hotkeysFile;
        private readonly string bridgeFile;
        private readonly Dictionary<int, HotkeyBinding> idMap = new Dictionary<int, HotkeyBinding>();
        private readonly Timer pollTimer = new Timer();
        private DateTime lastMtime = DateTime.MinValue;
        private bool isPremiereActive = false;

        public HotkeyWindow()
        {
            CreateHandle(new CreateParams());
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            appDir = Path.Combine(appData, "DowStream");
            hotkeysFile = Path.Combine(appDir, "hotkeys.json");
            bridgeFile = Path.Combine(appDir, "bridge.json");

            pollTimer.Interval = 500;
            pollTimer.Tick += OnPollTick;
            pollTimer.Start();
            CheckState(true);
        }

        private bool IsPremiereForeground()
        {
            try
            {
                IntPtr hwnd = GetForegroundWindow();
                if (hwnd == IntPtr.Zero) return false;
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid == 0) return false;
                using (Process p = Process.GetProcessById((int)pid))
                {
                    string name = (p.ProcessName ?? "").ToLowerInvariant();
                    return name.Contains("premiere") || name.Contains("cephtmlengine");
                }
            }
            catch
            {
                return false;
            }
        }

        private void OnPollTick(object sender, EventArgs e)
        {
            CheckState(false);
        }

        private void CheckState(bool force)
        {
            bool active = IsPremiereForeground();
            bool fileChanged = false;
            if (File.Exists(hotkeysFile))
            {
                DateTime mtime = File.GetLastWriteTimeUtc(hotkeysFile);
                if (mtime > lastMtime)
                {
                    lastMtime = mtime;
                    fileChanged = true;
                }
            }

            if (active != isPremiereActive || (active && (fileChanged || force)))
            {
                isPremiereActive = active;
                if (isPremiereActive)
                {
                    ReloadBindings();
                }
                else
                {
                    UnregisterAll();
                }
            }
        }

        private void UnregisterAll()
        {
            foreach (int id in idMap.Keys)
            {
                UnregisterHotKey(Handle, id);
            }
            idMap.Clear();
        }

        private void ReloadBindings()
        {
            UnregisterAll();
            if (!File.Exists(hotkeysFile)) return;
            try
            {
                string json = File.ReadAllText(hotkeysFile, Encoding.UTF8);
                var ser = new JavaScriptSerializer();
                var list = ser.Deserialize<List<HotkeyBinding>>(json);
                if (list == null) return;

                int idx = 1;
                foreach (var b in list)
                {
                    if (b == null || b.winVk <= 0) continue;
                    if (RegisterHotKey(Handle, idx, (uint)b.winMods, (uint)b.winVk))
                    {
                        idMap[idx] = b;
                    }
                    idx++;
                }
            }
            catch { }
        }

        private int ResolvePort()
        {
            try
            {
                if (File.Exists(bridgeFile))
                {
                    string json = File.ReadAllText(bridgeFile, Encoding.UTF8);
                    var ser = new JavaScriptSerializer();
                    var cfg = ser.Deserialize<BridgeConfig>(json);
                    if (cfg != null && cfg.port > 0) return cfg.port;
                }
            }
            catch { }
            return 47999;
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_HOTKEY)
            {
                int id = m.WParam.ToInt32();
                HotkeyBinding binding;
                if (idMap.TryGetValue(id, out binding))
                {
                    int port = ResolvePort();
                    System.Threading.ThreadPool.QueueUserWorkItem(_ =>
                    {
                        try
                        {
                            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/hotkey-fired");
                            req.Method = "POST";
                            req.ContentType = "application/json";
                            req.Timeout = 2000;
                            var ser = new JavaScriptSerializer();
                            byte[] bytes = Encoding.UTF8.GetBytes(ser.Serialize(new { id = binding.id, combo = binding.combo }));
                            req.ContentLength = bytes.Length;
                            using (Stream s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
                            using (req.GetResponse()) { }
                        }
                        catch { }
                    });
                }
            }
            base.WndProc(ref m);
        }

        public void Dispose()
        {
            pollTimer.Stop();
            UnregisterAll();
            DestroyHandle();
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            if (args != null && args.Length > 0 && args[0] == "--version")
            {
                Console.WriteLine("dowstream-hotkey 1.8.0 (win32)");
                return;
            }
            using (var win = new HotkeyWindow())
            {
                Application.Run();
            }
        }
    }
}
