import DenonControl
import SwiftUI

/// The amplifier: what is playing, and everything that is usually changed while listening.
struct ReceiverView: View {
    @ObservedObject private var avr = AvrHub.shared
    @Environment(\.scenePhase) private var phase
    @State private var shown = false

    var body: some View {
        NavigationStack {
            Group {
                if let state = avr.state { ReceiverHome(state: state) } else { ReceiverConnect() }
            }
            .navigationTitle(avr.state?.friendlyName ?? "アンプ")
            .navigationBarTitleDisplayMode(.inline)
        }
        .onAppear { shown = true; avr.watching = true }
        .onDisappear { shown = false; avr.watching = false }
        .onChange(of: phase) { avr.watching = shown && phase != .background }
        .alert("変更できませんでした", isPresented: Binding(get: { avr.failure != nil }, set: { if !$0 { avr.failure = nil } })) {
            Button("OK") {}
        } message: {
            Text(avr.failure ?? "")
        }
    }
}

/// Receivers on this network, or the reason why there is none.
private struct ReceiverConnect: View {
    @ObservedObject private var avr = AvrHub.shared
    @StateObject private var finder = ReceiverFinder()
    @Environment(\.scenePhase) private var phase

    var body: some View {
        // Connected, the receiver still takes seconds to list its state.
        let connecting = avr.connecting || avr.running || finder.connecting
        ContentUnavailableView {
            Label(connecting ? "AVアンプに接続しています" : "AVアンプに接続していません", systemImage: "hifireceiver")
        } description: {
            if !connecting { Text(avr.status.isEmpty ? "同じネットワークのDenon・Marantzのアンプを操作できます。" : avr.status) }
        } actions: {
            if connecting {
                ProgressView()
            } else {
                ForEach(finder.found) { found in Button("\(found.id)に接続") { finder.connect(found) }.buttonStyle(.borderedProminent) }
            }
        }
        .onAppear { finder.start() }
        .onDisappear { finder.stop() }
        .onChange(of: phase) { if phase == .active { finder.resume() } }
    }
}

private struct ReceiverHome: View {
    @ObservedObject private var avr = AvrHub.shared
    let state: ReceiverState
    @State private var quickSelect: [String] = []

    private var on: Bool { state.zones["zone1"]?.power == "ON" }

    var body: some View {
        List {
            if on {
                Section { SignalSummary(state: state, report: avr.report) }
                Section { ChannelMap(state: state) }
                Section {
                    Picker("入力", selection: Binding(get: { state.zones["zone1"]?.source ?? "" }, set: { avr.send(.source(1, $0)) })) {
                        ForEach(state.sources.filter(\.enabled), id: \.function) { source in
                            Text(source.displayName.flatMap { $0.isEmpty ? nil : $0 } ?? source.name).tag(source.function)
                        }
                    }
                    .pickerStyle(.navigationLink)
                    NavigationLink { SoundModeView() } label: { LabeledContent("サウンドモード", value: state.signal.soundMode ?? "—") }
                }
                Section {
                    link("音質", "slider.horizontal.3", .sound)
                    link("Audyssey", "waveform.badge.mic", .audyssey)
                    link("サラウンド", "hifispeaker.2", .surround)
                    link("サブウーファー", "speaker.wave.3", .subwoofer)
                    NavigationLink { SpeakerSetupView() } label: { Label("スピーカーの構成", systemImage: "hifispeaker.arrow.forward") }
                    NavigationLink { ChannelLevelView() } label: { Label("チャンネルレベル", systemImage: "chart.bar") }
                }
            } else {
                Section {
                    ContentUnavailableView {
                        Label("スタンバイ中", systemImage: "power")
                    } actions: {
                        Button("電源を入れる") { avr.send(.power(1, true)) }.buttonStyle(.borderedProminent)
                    }
                }
            }
            Section {
                link("映像", "tv", .video)
                link("本体", "gearshape", .system)
                ForEach([2, 3], id: \.self) { zone in
                    NavigationLink { ZoneView(zone: zone) } label: {
                        LabeledContent { Text(state.zones["zone\(zone)"]?.power == "ON" ? "オン" : "オフ") } label: {
                            Label(state.zones["zone\(zone)"]?.name ?? "Zone \(zone)", systemImage: "\(zone).square")
                        }
                    }
                }
            } footer: {
                if avr.measuring { Text("測定中は、ミュートと電源オフ以外は変更できません。") } else if !avr.reachable { Text(avr.status) }
            }
        }
        .disabled(!avr.reachable)
        .safeAreaBar(edge: .bottom) { if on { VolumeBar(zone: 1).padding(.horizontal).padding(.vertical, 8) } }
        .toolbar {
            if on {
                Menu("クイックセレクト", systemImage: "star") {
                    ForEach(Array(quickSelect.enumerated()), id: \.offset) { index, name in
                        Button(name) { avr.send(.quickSelect(index + 1)) }
                    }
                }
                Button("電源を切る", systemImage: "power") { avr.send(.power(1, false)) }
            }
        }
        .task {
            guard quickSelect.isEmpty, let names = try? await avr.controller?.client.read("get_quick_select").0 else { return }
            quickSelect = (1...4).map { number in
                let name = names.string("cmd/Name\(number)"), source = names.string("cmd/Source\(number)")
                return source.isEmpty ? name : "\(name)（\(source)）"
            }
        }
    }

    private func link(_ title: String, _ image: String, _ group: ReceiverSetting.Group) -> some View {
        NavigationLink { ReceiverSettingsView(title: title, group: group) } label: { Label(title, systemImage: image) }
    }
}

// MARK: - Signal

private struct SignalSummary: View {
    let state: ReceiverState
    let report: ReceiverReport

    var body: some View {
        let signal = state.signal
        VStack(alignment: .leading, spacing: 2) {
            Text(signal.format ?? "信号なし").font(.title.bold())
            let details = [signal.carrier, signal.sampleRate, signal.channels.map { "\($0) ch" }].compactMap(\.self)
            if !details.isEmpty { Text(details.joined(separator: " · ")).foregroundStyle(.secondary) }
        }
        .accessibilityElement(children: .combine)
        if let video = signal.video {
            LabeledContent("映像", value: [video, report.inputHDR ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))
        }
    }
}

/// The receiver's own channel display: the seat is in the middle, the screen at the top.
private struct ChannelMap: View {
    let state: ReceiverState
    @State private var method = "get_input_signal"

    var body: some View {
        VStack(spacing: 12) {
            Picker("表示", selection: $method) {
                Text("入力信号").tag("get_input_signal")
                Text("スピーカー").tag("get_active_speaker")
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            Grid(horizontalSpacing: 6, verticalSpacing: 6) {
                ForEach(Array(state.grid(method).enumerated()), id: \.offset) { _, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            if let cell {
                                Text(cell.name)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(cell.active ? AnyShapeStyle(.white) : AnyShapeStyle(.secondary))
                                    .frame(maxWidth: .infinity, minHeight: 32)
                                    .background(cell.active ? AnyShapeStyle(.tint) : AnyShapeStyle(.quaternary), in: .rect(cornerRadius: 8))
                                    .accessibilityValue(cell.active ? "あり" : "なし")
                            } else {
                                Color.clear.frame(maxWidth: .infinity, minHeight: 32).accessibilityHidden(true)
                            }
                        }
                    }
                }
            }
        }
        .padding(.vertical, 4)
    }
}

// MARK: - Volume

private struct VolumeBar: View {
    @ObservedObject private var avr = AvrHub.shared
    let zone: Int

    var body: some View {
        let state = avr.state?.zones["zone\(zone)"], volume = avr.volume(zone) ?? 0, muted = state?.muted == true, step = DenonCommand.volumeStep(zone: zone)
        HStack(spacing: 12) {
            Button(muted ? "ミュートを解除" : "ミュート", systemImage: muted ? "speaker.slash.fill" : "speaker.wave.2.fill") { avr.send(.mute(zone, !muted)) }
                .labelStyle(.iconOnly)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 32)
            // Rounded here: a stepped slider draws a tick for each of its 200 steps.
            Slider(value: Binding(get: { volume }, set: { avr.setVolume(($0 / step).rounded() * step, zone: zone) }), in: 0...max(state?.limit ?? 98, 1)) { Text("音量") }
                .accessibilityValue(Text(volume, format: .number))
                .accessibilityAdjustableAction { avr.setVolume(min(max(volume + ($0 == .increment ? step : -step), 0), state?.limit ?? 98), zone: zone) }
                .disabled(state?.volume == nil || avr.measuring)
            Text(state?.displayType == "RELATIVE" ? (volume - 80).formatted(.number.precision(.fractionLength(1))) + " dB" : volume.formatted(.number.precision(.fractionLength(1))))
                .monospacedDigit()
                .foregroundStyle(muted ? .secondary : .primary)
                .frame(minWidth: 44, alignment: .trailing)
        }
        .disabled(!avr.reachable)
    }
}

private struct ZoneView: View {
    @ObservedObject private var avr = AvrHub.shared
    let zone: Int

    var body: some View {
        let state = avr.state?.zones["zone\(zone)"], on = state?.power == "ON"
        Form {
            Toggle("電源", isOn: Binding(get: { on }, set: { avr.send(.power(zone, $0)) }))
            if on {
                VolumeBar(zone: zone)
                Picker("入力", selection: Binding(get: { state?.source ?? "" }, set: { avr.send(.source(zone, $0)) })) {
                    Text("メインゾーンと同じ").tag("SOURCE")
                    ForEach(avr.state?.sources.filter(\.enabled) ?? [], id: \.function) { source in
                        Text(source.displayName.flatMap { $0.isEmpty ? nil : $0 } ?? source.name).tag(source.function)
                    }
                }
                .pickerStyle(.navigationLink)
            }
        }
        .disabled(avr.measuring)
        .navigationTitle(state?.name ?? "Zone \(zone)")
    }
}

// MARK: - Sound mode

private struct SoundModeView: View {
    @ObservedObject private var avr = AvrHub.shared

    var body: some View {
        List {
            Section {
                Picker("種類", selection: Binding(get: { avr.state?.genre.flatMap(Int.init) ?? 0 }, set: { avr.send(.soundGenre($0)) })) {
                    ForEach(Array(["ムービー", "ミュージック", "ゲーム", "ピュア"].enumerated()), id: \.offset) { Text($1).tag($0 + 1) }
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            } footer: {
                Text("種類を切り替えると、その種類で最後に使ったモードになります。")
            }
            Section {
                ForEach(Array((avr.state?.modes ?? []).enumerated()), id: \.offset) { _, mode in
                    Button {
                        if let number = mode.number { avr.send(.soundMode(number)) }
                    } label: {
                        HStack {
                            Text(mode.name).foregroundStyle(.primary)
                            Spacer()
                            if mode.selected { Image(systemName: "checkmark").foregroundStyle(.tint).fontWeight(.semibold) }
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(mode.selected ? .isSelected : [])
                }
            } header: {
                if avr.refreshing { ProgressView() }
            }
        }
        .disabled(avr.measuring)
        .navigationTitle("サウンドモード")
    }
}

// MARK: - Settings

/// Shows its content once the receiver's control port is open, and the reason when it is not.
private struct ControlPortContent<Content: View>: View {
    @ObservedObject private var avr = AvrHub.shared
    let ready: Bool
    @ViewBuilder let content: () -> Content

    var body: some View {
        if case .failed(let reason) = avr.session {
            ContentUnavailableView {
                Label("設定を読めません", systemImage: "cable.connector.slash")
            } description: {
                Text(reason)
            } actions: {
                Button("もう一度接続") { avr.openSession() }
            }
        } else if ready {
            content().disabled(avr.measuring || avr.session != .open)
        } else {
            Group {
                if avr.settingsRead {
                    ContentUnavailableView("変更できる設定がありません", systemImage: "slider.horizontal.3", description: Text("使える設定は、入力やサウンドモードによって変わります。"))
                } else {
                    ProgressView()
                }
            }
            // A receiver that is starting up does not answer yet.
            .task { while (try? await Task.sleep(for: .seconds(5))) != nil { avr.askSettings(restart: false) } }
        }
    }
}

private struct ReceiverSettingsView: View {
    @ObservedObject private var avr = AvrHub.shared
    let title: String
    let group: ReceiverSetting.Group

    var body: some View {
        let settings = ReceiverSetting.all.filter { $0.group == group && avr.report[$0] != nil }
        ControlPortContent(ready: !settings.isEmpty) {
            Form {
                ForEach(settings) { SettingRow(setting: $0, token: avr.token($0) ?? "") }
                if group == .video, let output = avr.report.outputHDR, !output.isEmpty { LabeledContent("テレビへの出力", value: output) }
            }
        }
        .navigationTitle(title)
        .task { await avr.ask(group.queries) }
    }
}

private struct SettingRow: View {
    let setting: ReceiverSetting
    let token: String

    private var selection: Binding<String> { Binding(get: { token }, set: { AvrHub.shared.set(setting, $0) }) }

    var body: some View {
        switch setting.kind {
        case .toggle:
            Toggle(setting.title, isOn: Binding(get: { token == "ON" }, set: { selection.wrappedValue = $0 ? "ON" : "OFF" }))
        case .choice(let choices):
            Picker(setting.title, selection: selection) {
                ForEach(choices) { Text($0.title).tag($0.token) }
                // The sleep timer counts down between the values that can be set.
                if !choices.contains(where: { $0.token == token }) { Text(Int(token).map { "残り\($0)分" } ?? token).tag(token) }
            }
        case .level(let range, let step, let unit, _):
            let value = setting.number(token) ?? 0
            Stepper(value: Binding(get: { value }, set: { if let token = setting.token($0) { selection.wrappedValue = token } }), in: range, step: step) {
                LabeledContent(setting.title, value: quantity(value, unit, step: step, signed: range.lowerBound < 0))
            }
        }
    }
}

/// "+1.5 dB", "0.0 dB", "40 ms".
private func quantity(_ value: Double, _ unit: String, step: Double = 0.5, signed: Bool = true) -> String {
    let number = value.formatted(.number.precision(.fractionLength(step < 1 ? 1 : 0)).sign(strategy: signed ? .always(includingZero: false) : .automatic))
    return unit.isEmpty ? number : "\(number) \(unit)"
}

private struct ChannelLevelView: View {
    @ObservedObject private var avr = AvrHub.shared
    @State private var resetting = false

    var body: some View {
        Form {
            Section {
                ForEach((avr.state?.channels ?? []).filter { $0.active && $0.value != nil }, id: \.name) { channel in
                    let value = avr.level(channel) ?? 24
                    Stepper(value: Binding(get: { value }, set: { avr.setLevel($0, of: channel) }), in: 0...48) {
                        LabeledContent(channel.name, value: quantity(Double(value - 24) / 2, "dB"))
                    }
                }
            } footer: {
                Text("いまの入力だけに効く調整です。部屋に合わせた補正は「スピーカーの構成」にあります。")
            }
            Section { Button("すべて0 dBに戻す", role: .destructive) { resetting = true } }
        }
        .disabled(avr.measuring)
        .navigationTitle("チャンネルレベル")
        .confirmationDialog("いまの入力のチャンネルレベルをすべて0 dBに戻しますか？", isPresented: $resetting, titleVisibility: .visible) {
            Button("0 dBに戻す", role: .destructive) { avr.send(.resetChannels) }
        }
    }
}

private struct SpeakerSetupView: View {
    @ObservedObject private var avr = AvrHub.shared

    var body: some View {
        let setup = avr.report.speakers, groups = setup.installed
        ControlPortContent(ready: !groups.isEmpty) {
            Form {
                if !avr.earlierSpeakers.isEmpty { Section { NavigationLink("以前の構成") { EarlierSpeakersView() } } }
                Section {
                    Toggle("すべて同じクロスオーバー", isOn: Binding(get: { setup.usesSharedCrossover }, set: { avr.change([.sharedCrossover($0)]) }))
                    if setup.usesSharedCrossover, let hertz = setup.sharedCrossover { CrossoverPicker(group: "ALL", hertz: hertz) }
                }
                ForEach(groups, id: \.code) { group in
                    Section(group.title) {
                        if let size = setup.sizes[group.code], ["LAR", "SMA"].contains(size) {
                            Picker("大きさ", selection: Binding(get: { size }, set: { avr.change([.size(group.code, large: $0 == "LAR")]) })) {
                                Text("大").tag("LAR")
                                Text("小").tag("SMA")
                            }
                            if size == "SMA", !setup.usesSharedCrossover, let hertz = setup.crossovers[group.code] { CrossoverPicker(group: group.code, hertz: hertz) }
                        }
                        ForEach(group.channels, id: \.self) { channel in
                            if let distance = setup.distances[channel] { DistanceRow(channel: channel, hundredths: distance, unit: setup.distanceInFeet ? "ft" : "m") }
                            if let level = setup.levels[channel] {
                                Stepper(value: Binding(get: { level }, set: { avr.change([.level(channel, $0)]) }), in: -12...12, step: 0.5) {
                                    LabeledContent("\(channel) レベル", value: quantity(level, "dB"))
                                }
                            }
                        }
                    }
                }
            }
            .disabled(avr.writingSpeakers)
        }
        .navigationTitle("スピーカーの構成")
        .task { await avr.ask(ReceiverSpeakerSetup.queries) }
        .toolbar { if avr.writingSpeakers { ProgressView() } }
    }
}

/// The setups that changes made in this app have replaced.
private struct EarlierSpeakersView: View {
    @ObservedObject private var avr = AvrHub.shared
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            Section {
                ForEach(avr.earlierSpeakers, id: \.date) { backup in
                    EarlierSpeakersRow(backup: backup, differences: avr.report.speakers.changes(to: backup.setup).count) { avr.restoreSpeakers(backup); dismiss() }
                }
            } footer: {
                Text("このアプリで変更する前の構成です。")
            }
        }
        .navigationTitle("以前の構成")
    }
}

/// Has its own dialog, which then points at this row.
private struct EarlierSpeakersRow: View {
    let backup: AvrHub.SpeakerBackup
    let differences: Int
    let restore: () -> Void
    @State private var asking = false

    var body: some View {
        Button { asking = true } label: {
            LabeledContent("\(backup.date.formatted(date: .abbreviated, time: .shortened))より前", value: "\(differences)か所の違い")
        }
        .foregroundStyle(.primary)
        .confirmationDialog("この構成に戻しますか？", isPresented: $asking, titleVisibility: .visible) {
            Button("戻す", action: restore)
        } message: {
            Text("いまの構成も残るので、あとで元に戻せます。")
        }
    }
}

private struct CrossoverPicker: View {
    let group: String
    let hertz: Int

    var body: some View {
        Picker("クロスオーバー", selection: Binding(get: { hertz }, set: { AvrHub.shared.change([.crossover(group, $0)]) })) {
            ForEach(ReceiverSpeakerSetup.crossoverChoices, id: \.self) { Text("\($0) Hz").tag($0) }
        }
    }
}

private struct DistanceRow: View {
    let channel: String
    let hundredths: Int
    let unit: String
    @State private var value: Double?
    @FocusState private var editing: Bool

    var body: some View {
        LabeledContent("\(channel) 距離") {
            HStack(spacing: 4) {
                TextField("距離", value: Binding(get: { value ?? Double(hundredths) / 100 }, set: { value = $0 }), format: .number.precision(.fractionLength(2)))
                    .keyboardType(.decimalPad)
                    .multilineTextAlignment(.trailing)
                    .focused($editing)
                    .fixedSize()
                Text(unit)
            }
        }
        .toolbar {
            if editing { ToolbarItem(placement: .keyboard) { Button("完了") { editing = false } } }
        }
        .onChange(of: editing) {
            guard !editing, let value else { return }
            self.value = nil
            let wanted = Int((value * 100).rounded())
            if wanted != hundredths { AvrHub.shared.change([.distance(channel, wanted)]) }
        }
    }
}
