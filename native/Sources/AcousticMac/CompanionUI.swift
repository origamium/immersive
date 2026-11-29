import AppKit
import SwiftUI
import ServiceManagement

struct CompanionView:View {
    @StateObject private var receiver=ReceiverModel()
    @State private var launchAtLogin=SMAppService.mainApp.status == .enabled
    @State private var status=""
    var body:some View {VStack(alignment:.leading,spacing:0){
        ReceiverView(model:receiver)
        HStack{Toggle("ログイン時にMac Companionを起動",isOn:Binding(get:{launchAtLogin},set:{setLaunchAtLogin($0)}));Text(status).font(.caption).foregroundStyle(.secondary)}.padding(.horizontal,28).padding(.bottom,16)
    }.frame(minWidth:620,minHeight:550).preferredColorScheme(.dark)}
    private func setLaunchAtLogin(_ enabled:Bool) {Task{do{if enabled {try SMAppService.mainApp.register()}else{try await SMAppService.mainApp.unregister()};launchAtLogin=SMAppService.mainApp.status == .enabled;status=SMAppService.mainApp.status == .requiresApproval ? "システム設定のログイン項目で許可してください":"ログイン時の起動設定を更新しました"}catch{status=error.localizedDescription}}}
}
@MainActor final class CompanionDelegate:NSObject,NSApplicationDelegate {
    var window:NSWindow?
    var statusItem:NSStatusItem?
    func applicationDidFinishLaunching(_ notification:Notification) {let window=NSWindow(contentRect:NSRect(x:0,y:0,width:660,height:590),styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false);window.title="Immersive Acoustic Lab";window.contentView=NSHostingView(rootView:CompanionView());window.center();window.makeKeyAndOrderFront(nil);self.window=window;let item=NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength);item.button?.title="Immersive";let menu=NSMenu();menu.addItem(withTitle:"ウィンドウを表示",action:#selector(showWindow),keyEquivalent:"").target=self;menu.addItem(withTitle:"Immersiveを終了",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q");item.menu=menu;statusItem=item;NSApp.activate(ignoringOtherApps:true)}
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {false}
    @objc func showWindow() {window?.makeKeyAndOrderFront(nil);NSApp.activate(ignoringOtherApps:true)}
}
