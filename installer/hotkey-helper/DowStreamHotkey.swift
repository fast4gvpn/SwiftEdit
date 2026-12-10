import AppKit
import Carbon
import Foundation

struct HotkeyBinding: Codable {
    let id: String
    let combo: String
    let keyCode: UInt32
    let carbonMods: UInt32
}

struct BridgeConfig: Codable {
    let port: Int
}

final class HotkeyDaemon {
    private let appSupportDir: URL
    private let hotkeysFile: URL
    private let bridgeFile: URL
    private let allowAnyApp: Bool

    private var registeredRefs: [EventHotKeyRef] = []
    private var idMap: [UInt32: HotkeyBinding] = [:]
    private var lastMtime: Date?
    private var isPremiereFrontmost = false

    init(allowAnyApp: Bool) {
        let home = FileManager.default.homeDirectoryForCurrentUser
        self.appSupportDir = home.appendingPathComponent("Library/Application Support/DowStream")
        self.hotkeysFile = appSupportDir.appendingPathComponent("hotkeys.json")
        self.bridgeFile = appSupportDir.appendingPathComponent("bridge.json")
        self.allowAnyApp = allowAnyApp
    }

    func start() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)

        installCarbonHandler()
        updateFrontmostState(NSWorkspace.shared.frontmostApplication)

        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            self?.updateFrontmostState(app)
        }

        Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            self?.checkConfigReload()
        }

        reloadBindings(force: true)
        app.run()
    }

    private func installCarbonHandler() {
        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(
            GetApplicationEventTarget(),
            { (_, event, userData) -> OSStatus in
                guard let event = event, let userData = userData else { return noErr }
                var hkID = EventHotKeyID()
                let status = GetEventParameter(
                    event,
                    EventParamName(kEventParamDirectObject),
                    EventParamType(typeEventHotKeyID),
                    nil,
                    MemoryLayout<EventHotKeyID>.size,
                    nil,
                    &hkID
                )
                if status == noErr {
                    let daemon = Unmanaged<HotkeyDaemon>.fromOpaque(userData).takeUnretainedValue()
                    daemon.handleHotKeyPressed(numericId: hkID.id)
                }
                return noErr
            },
            1,
            &eventType,
            selfPtr,
            nil
        )
    }

    private func updateFrontmostState(_ app: NSRunningApplication?) {
        let bundleId = app?.bundleIdentifier?.lowercased() ?? ""
        let name = app?.localizedName?.lowercased() ?? ""
        let active = allowAnyApp || bundleId.contains("premiere") || name.contains("premiere")
        if active != isPremiereFrontmost {
            isPremiereFrontmost = active
            if isPremiereFrontmost {
                reloadBindings(force: true)
            } else {
                unregisterAll()
            }
        }
    }

    private func checkConfigReload() {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: hotkeysFile.path),
              let mtime = attrs[.modificationDate] as? Date else {
            return
        }
        if lastMtime == nil || mtime > lastMtime! {
            lastMtime = mtime
            reloadBindings(force: true)
        }
    }

    private func unregisterAll() {
        for ref in registeredRefs {
            UnregisterEventHotKey(ref)
        }
        registeredRefs.removeAll()
        idMap.removeAll()
    }

    private func reloadBindings(force: Bool) {
        unregisterAll()
        guard isPremiereFrontmost || allowAnyApp else { return }
        guard let data = try? Data(contentsOf: hotkeysFile),
              let bindings = try? JSONDecoder().decode([HotkeyBinding].self, from: data) else {
            return
        }

        let signature: OSType = 0x44575354 // 'DWST'
        for (idx, binding) in bindings.enumerated() {
            let numericId = UInt32(idx + 1)
            let hotKeyID = EventHotKeyID(signature: signature, id: numericId)
            var ref: EventHotKeyRef?
            let status = RegisterEventHotKey(
                binding.keyCode,
                binding.carbonMods,
                hotKeyID,
                GetApplicationEventTarget(),
                0,
                &ref
            )
            if status == noErr, let validRef = ref {
                registeredRefs.append(validRef)
                idMap[numericId] = binding
            }
        }
    }

    private func resolveTargetPort() -> Int {
        if let data = try? Data(contentsOf: bridgeFile),
           let cfg = try? JSONDecoder().decode(BridgeConfig.self, from: data),
           cfg.port > 0 {
            return cfg.port
        }
        return 4799
    }

    private func handleHotKeyPressed(numericId: UInt32) {
        guard let binding = idMap[numericId] else { return }
        let port = resolveTargetPort()
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/hotkey-fired") else { return }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 2.0
        let payload: [String: String] = ["id": binding.id, "combo": binding.combo]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        URLSession.shared.dataTask(with: req).resume()
    }
}

let allowAny = CommandLine.arguments.contains("--allow-any-app")
if CommandLine.arguments.contains("--version") {
    print("dowstream-hotkey 1.0.0")
    exit(0)
}
let daemon = HotkeyDaemon(allowAnyApp: allowAny)
daemon.start()
