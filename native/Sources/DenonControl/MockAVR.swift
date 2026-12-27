import Foundation

/// Offline stand-in for an AVC-A110 with a 7.1.6 room, for tests and for trying the screens without the hardware.
/// Its observations cannot be used as measured AVR evidence.
public actor MockAVR:DenonHTTP {
    public nonisolated var simulated:Bool {true}
    private struct Signal {var name:String,rate:String,format:String,channels:Set<String>,mode:String,video:String,range:String}
    private static let floor:Set=["FL","FR","C","LFE","SL","SR"]
    private static let signals:[String:Signal]=[
        "MPLAY":.init(name:"Dolby Atmos",rate:"48 kHz",format:"3/2/.1",channels:floor,mode:"Dolby Atmos",video:"4K60",range:"Dolby Vision"),
        "BD":.init(name:"Dolby Atmos - TrueHD",rate:"48 kHz",format:"3/4/.1",channels:floor.union(["SBL","SBR"]),mode:"Dolby Atmos",video:"4K24",range:"HDR10"),
        "TV":.init(name:"IMAX DTS",rate:"48 kHz",format:"3/4/.1",channels:floor.union(["SBL","SBR"]),mode:"IMAX DTS",video:" --- ",range:" --- "),
        "CD":.init(name:"PCM",rate:"44.1 kHz",format:"2/0/.0",channels:["FL","FR"],mode:"Stereo",video:" --- ",range:" --- "),
    ]
    private static let inputGrid=["FHL","LFE","","EXT","FHR","FWL","FL","C","FR","FWR","SHL","SL","TS","SR","SHR","","SBL","SB","SBR",""]
    private static let speakerGrid=["FHL","SW","","","FHR","","FL","C","FR","","TML","SL","","SR","TMR","RHL","SBL","","SBR","RHR"]
    private static let inputs=[("CBL/SAT","CBL/SAT"),("Blu-ray","Blu-ray"),("GAME","Game"),("Media Player","Apple TV"),("CD","CD"),("NETWORK","HEOS Music"),("TV AUDIO","TV Audio")]

    private var volumes=[1:40.0,2:30,3:30],powers=[1:true,2:false,3:false],mutes=[1:false,2:false,3:false]
    private var sources=[1:"CD",2:"CD",3:"CD"],mode="Stereo",genre=1
    private var channels=Dictionary(uniqueKeysWithValues:["FL","FR","C","SL","SR","SBL","SBR","FHL","FHR","TML","TMR","RHL","RHR","SW"].map{($0,24)})
    private var settings=["PSTONE CTRL ":"OFF","PSBAS ":"50","PSTRE ":"50","PSDEH ":"OFF","PSRSTR ":"OFF","PSGEQ ":"OFF","PSDELAY ":"000","PSMULTEQ:":"AUDYSSEY","PSDYNEQ ":"ON","PSREFLEV ":"0","PSDYNVOL ":"OFF","PSLFC ":"OFF","PSCNTAMT ":"04","PSCINEMA EQ.":"OFF","PSLOM ":"OFF","PSDRC ":"OFF","PSDIC ":"00","PSCES ":"OFF","PSSPV ":"OFF","PSNEURAL ":"ON","PSIMAX ":"AUTO","PSAUROMODE ":"EXP","PSAUROPR ":"MED","PSAUROST ":"10","PSSWL ":"50","PSLFE ":"00","PSBSC ":"00","SSSWM ":"LFE","SSLFL ":"120","VSMONI":"AUTO","VSAUDIO ":"AMP","VSVPM":"AUTO","SLP":"OFF","ECO":"AUTO","STBY":"OFF","DIM ":"BRI","MNZST ":"OFF","SSVCTZMALIM ":"080"]
    private var dialog=(on:false,level:"50")
    /// Setup menu lines by their code ("SSSDEFL" → "0300").
    private var setup:[String:String]={
        var lines=["SSCFR":"IDV","SSCFRALL":"080","SSSDESTP":"02M"]
        let present:Set=["FRO","CEN","SUA","SBK","FRH","TPM","RHE","SWF"]
        for group in ReceiverSpeakerSetup.groups {
            lines["SSSPC"+group.code]=group.code=="SWF" ? "1SP":present.contains(group.code) ? "SMA":"NON"
            if group.code != "SWF" {lines["SSCFR"+group.code]="080"}
            for channel in group.channels {lines["SSSDE"+channel]="0300";lines["SSLEV"+channel]="50"}
        }
        return lines
    }()
    private var listener:(@Sendable (String)->Void)?
    public init(source:String="CD") {sources[1]=source;mode=Self.signals[source]?.mode ?? "Stereo"}

    private var signal:Signal? {powers[1]==true ? Self.signals[sources[1] ?? ""]:nil}
    private var modes:[String] {[["Stereo","Multi Ch Stereo","Mono Movie","Virtual"],["Stereo","Multi Ch Stereo","Rock Arena","Jazz Club"],["Stereo","Multi Ch Stereo","Video Game"],["Direct","Pure Direct","Auto"]][genre-1]+(genre<4 && signal.map{$0.mode != "Stereo"}==true ? [signal!.mode]:[])}

    public func request(port:Int,path:String,body:Data?) async throws -> Data {
        guard port==8080 else {throw DenonError.invalid("Simulator has no setup/UPnP/HEOS")}
        if path.contains("formiPhoneAppDirect.xml?") {
            try command(String(path.split(separator:"?",maxSplits:1)[1]).removingPercentEncoding ?? "");return Data()
        }
        if path.contains("Deviceinfo") {return Data("<Device_Info><ModelName>SIMULATOR</ModelName><FriendlyName>Simulator — no hardware</FriendlyName></Device_Info>".utf8)}
        let query=try XMLNode.parse(body ?? Data())
        if let set=query.nodes("cmd").first(where:{$0.string("name").hasPrefix("SetSoundMode")}),let value=Int(set.string("list/param")) {
            if set.string("name")=="SetSoundMode" {guard (1...4).contains(value) else {return Data("<rx>NG</rx>".utf8)};genre=value;mode=modes[0]}
            else {guard modes.indices.contains(value-1) else {return Data("<rx>NG</rx>".utf8)};mode=modes[value-1]}
            listener?("MS"+mode.uppercased());return Data("<rx>OK</rx>".utf8)
        }
        return Self.reply(to:query,content)
    }
    /// Answers every command of a request the way the receiver does: in order, extended ones with their name.
    static func reply(to query:XMLNode,_ content:(String)->String)->Data {
        Data(("<rx>"+query.nodes("cmd").map {command in
            let name=command.string("name")
            return "<cmd>"+(name.isEmpty ? content(command.value):"<name>\(name)</name><list>\(content(name))</list>")+"</cmd>"
        }.joined()+"</rx>").utf8)
    }
    private func content(_ query:String)->String {
        func zones(_ text:(Int)->String)->String {(1...3).map{"<zone\($0)>\(text($0))</zone\($0)>"}.joined()}
        func parameters(_ list:KeyValuePairs<String,String>)->String {list.map{"<param name=\"\($0.key)\" control=\"1\">\($0.value)</param>"}.joined()}
        func grid(_ prefix:String,_ names:[String],_ active:Set<String>,_ idle:Int)->String {
            names.enumerated().map{"<param name=\"\(prefix)\(Array("abcde")[$0.offset%5])\($0.offset/5+1)\" control=\"\($0.element.isEmpty ? 0:active.contains($0.element) ? 2:idle)\">\($0.element)</param>"}.joined()
        }
        switch query {
        case "GetAllZonePowerStatus":return zones{powers[$0]==true ? "ON":"OFF"}
        case "GetAllZoneVolume":return zones{"<volume>\((volumes[$0] ?? 0)-80)</volume><limit>\((Double(settings["SSVCTZMALIM "] ?? "") ?? 98)-80)</limit><disptype>ABSOLUTE</disptype><dispvalue>\(volumes[$0] ?? 0)</dispvalue>"}
        case "GetAllZoneMuteStatus":return zones{mutes[$0]==true ? "on":"off"}
        case "GetAllZoneSource":return zones{"<source>\(sources[$0] ?? "CD")</source>"}
        case "GetZoneName":return zones{["Main Zone","Zone2","Zone3"][$0-1]}
        case "GetFriendlyName":return "<friendlyname>Simulator — no hardware</friendlyname>"
        case "GetChLevel":return "<chlists>"+channels.sorted{$0.key<$1.key}.map{"<ch><name>\($0.key)</name><status>1</status><sptype>0</sptype><value>\($0.value)</value><level>\(Double($0.value-24)/2)dB</level></ch>"}.joined()+"</chlists>"
        case "GetDeletedSource":return "<functiondelete>"+Self.inputs.map{"<list><name>\($0.0)</name><FuncName>\($0.0)</FuncName><use>1</use></list>"}.joined()+"</functiondelete>"
        case "GetRenameSource":return "<functionrename>"+Self.inputs.map{"<list><name>\($0.0)</name><rename>\($0.1)      </rename></list>"}.joined()+"</functionrename>"
        case "GetQuickSelectName":return (1...4).map{"<Name\($0)>Quick Select \($0)  </Name\($0)>"}.joined()+["Blu-ray","Apple TV","CD","HEOS Music"].enumerated().map{"<Source\($0.offset+1)>\($0.element)  </Source\($0.offset+1)>"}.joined()
        case "GetSurroundModeStatus":return "<surround>\(mode)</surround>"
        case "GetSoundMode":return ["movie","music","game","pure"].enumerated().map{"<param name=\"\($0.element)\" control=\"2\">\($0.offset+1==genre ? 1:0)</param>"}.joined()
        case "GetSoundModeList":return "<param name=\"genrelist\" control=\"2\">\(genre)</param><list>"+modes.enumerated().map{"<value><listno>\($0.offset+1)</listno><dispname>\($0.element)</dispname><selected>\($0.element==mode ? 1:0)</selected></value>"}.joined()+"</list>"
        case "GetAudioInfo":return parameters(["inputmode":"Auto","output":"Speaker","signal":signal?.name ?? "Unknown","sound":mode,"fs":signal?.rate ?? ""])
        case "GetVideoInfo":return parameters(["videooutput":"Auto(Dual)","hdmisigin":signal?.video ?? " --- ","hdmisigout":signal?.video ?? " --- "])
        case "GetInputSignal":return grid("inputsig",Self.inputGrid,signal?.channels ?? [],1)
        case "GetActiveSpeaker":return grid("activesp",Self.speakerGrid,Set(mode=="Stereo" ? ["FL","FR","SW"]:Self.speakerGrid),1)
        default:return "<param name=\"simulated\" control=\"0\">NOT MEASURED</param>"
        }
    }

    func command(_ line:String) throws {
        let zone=line.hasPrefix("Z2") ? 2:line.hasPrefix("Z3") ? 3:1,value=zone==1 ? line:String(line.dropFirst(2))
        defer {echo(line)}
        if line=="PWON" || (zone>1 && value=="ON") {powers[zone]=true}
        else if line=="PWSTANDBY" || (zone>1 && value=="OFF") {powers[zone]=false}
        else if value=="MUON" {mutes[zone]=true}
        else if value=="MUOFF" {mutes[zone]=false}
        else if line=="CVZRL" {channels=channels.mapValues{_ in 24}}
        else if line.hasPrefix("CV") {let parts=line.dropFirst(2).split(separator:" ");guard parts.count==2,let wire=Int(parts[1]) else{throw DenonError.invalid("Invalid mock trim")};channels[String(parts[0])]=parts[1].count==3 ? (wire/10)*2+1-76:wire*2-76}
        else if line.hasPrefix("MSQUICK") {select(["BD","MPLAY","CD","NET"][(Int(line.suffix(1)) ?? 1)-1])}
        else if line.hasPrefix("MS") {mode=String(line.dropFirst(2))}
        else if line.hasPrefix("SI") {select(String(line.dropFirst(2)))}
        else if line=="PSDIL ON" || line=="PSDIL OFF" {dialog.on=line=="PSDIL ON"}
        else if line.hasPrefix("PSDIL ") {dialog.level=String(line.dropFirst(6))}
        else if let setting=ReceiverSetting.all.first(where:{line.hasPrefix($0.key) && $0.wire(String(line.dropFirst($0.key.count))) != nil}) {settings[setting.key]=String(line.dropFirst(setting.key.count))}
        else if line=="SSCFR ALL" || line=="SSCFR IDV" {setup["SSCFR"]=String(line.suffix(3))}
        else if line.hasPrefix("SS"),let space=line.firstIndex(of:" "),setup[String(line[..<space])] != nil {setup[String(line[..<space])]=String(line[line.index(after:space)...])}
        else {
            let text=zone==1 ? String(value.dropFirst(2)):value
            if text=="UP" {volumes[zone]=min(98,(volumes[zone] ?? 40)+0.5)}
            else if text=="DOWN" {volumes[zone]=max(0,(volumes[zone] ?? 40)-0.5)}
            else if let n=Int(text) {volumes[zone]=text.count==3 ? Double(n/10)+0.5:Double(n)}
            else if zone>1 {sources[zone]=value}
        }
    }
    private func select(_ source:String) {sources[1]=source;mode=Self.signals[source]?.mode ?? "Stereo";answer("SSINFAISFOR ?");answer("SSINFSIGHDR ?")}

    // MARK: Control port

    func listen(_ listener:(@Sendable (String)->Void)?) {self.listener=listener}
    private func echo(_ line:String) {listener?(line)}
    func answer(_ query:String) {
        switch query {
        case "SSINFAISFOR ?":echo("SSINFAISFOR "+(signal?.format ?? " / /.0"))
        case "SSINFSIGHDR ?":echo("SSINFSIGHDR I"+(signal?.range ?? " --- "));echo("SSINFSIGHDR O"+(signal?.range ?? " --- "))
        case "PSDIL ?":echo("PSDIL "+(dialog.on ? "ON":"OFF"));echo("PSDIL "+dialog.level)
        case _ where ReceiverSpeakerSetup.queries.contains(query):
            let family=String(query.prefix(5))
            for (code,value) in setup.sorted(by:{$0.key<$1.key}) where code.hasPrefix(family) {echo(code+" "+value)}
            echo(family+" END")
        default:for setting in ReceiverSetting.all where setting.query==query {if let value=settings[setting.key] {echo(setting.key+value)}}
        }
    }
}

/// The simulator's control port.
public final class MockLines:DenonLines {
    private let avr:MockAVR
    public init(_ avr:MockAVR) {self.avr=avr}
    public func open(onLine:@escaping @Sendable (String)->Void,onClose:@escaping @Sendable ()->Void) async {await avr.listen(onLine)}
    public func ask(_ queries:[String]) async {for query in queries {await avr.answer(query)}}
    public func send(_ command:DenonCommand) async throws {try await avr.command(command.wire())}
    public func close() {Task{await avr.listen(nil)}}
}
