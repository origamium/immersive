import XCTest
@testable import DenonControl

actor FakeAVR:DenonHTTP {
    var volume=40.0, center=24
    var muted=false, drop=false
    var writes:[String]=[]
    var concurrent=0, maximum=0, requests=0
    /// A command the receiver answers with an error, which spoils the whole group it is in.
    var broken:String?
    func fail(_ command:String?) {broken=command}
    func loseNextReply() {drop=true}
    func remoteCenter(_ value:Int) {center=value}
    func request(port:Int,path:String,body:Data?) async throws -> Data {
        requests+=1;concurrent+=1;maximum=max(maximum,concurrent);defer{concurrent-=1}
        try await Task.sleep(for:.milliseconds(1))
        if path.contains("formiPhoneAppDirect") {
            let wire=String(path.split(separator:"?",maxSplits:1)[1]).removingPercentEncoding!
            writes.append(wire)
            if wire=="MVUP" {volume+=0.5}
            if wire=="MVDOWN" {volume-=0.5}
            if wire=="MUON" {muted=true}
            if wire.hasPrefix("CVC "),let value=Double(wire.dropFirst(4)) {center=Int(value*2)-76}
            if drop {drop=false;throw URLError(.networkConnectionLost)}
            return Data()
        }
        if let broken,String(decoding:body ?? Data(),as:UTF8.self).contains(broken+"<") {return Data("<rx><error>3</error></rx>".utf8)}
        return MockAVR.reply(to:try XMLNode.parse(body ?? Data()),content)
    }
    private func content(_ query:String)->String {
        let content:String
        if query.contains("GetAllZoneVolume") {content=(1...3).map{"<zone\($0)><volume>\(volume-80)</volume><limit>18</limit></zone\($0)>"}.joined()}
        else if query.contains("GetAllZonePowerStatus") {content="<zone1>ON</zone1><zone2>STANDBY</zone2><zone3>STANDBY</zone3>"}
        else if query.contains("GetAllZoneMuteStatus") {content="<zone1>\(muted ? "on":"off")</zone1><zone2>off</zone2><zone3>off</zone3>"}
        else if query.contains("GetChLevel") {content="<chlists><ch><name>C</name><status>1</status><value>\(center)</value><sptype>0</sptype></ch></chlists>"}
        else if query.contains("GetDeletedSource") {content="<functiondelete><list><name>CD</name><FuncName>CD</FuncName><use>1</use></list></functiondelete>"}
        else if query.contains("GetAllZoneSource") {content="<zone1><source>CD</source></zone1>"}
        else {content="<param name=\"test\" control=\"0\">stable</param>"}
        return content
    }
}
final class ControllerTests:XCTestCase {
    func make(_ fake:FakeAVR) throws -> (ReceiverController,URL) {
        let url=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("journal.json")
        return (try ReceiverController(client:DenonClient(http:fake),journalURL:url),url)
    }
    func testSerialGateSpansAwaitsAndDeduplicatesAfterRestart() async throws {
        let fake=FakeAVR(),(controller,url)=try make(fake)
        let state=await controller.refresh()
        let operation=ReceiverOperation(expectedRevision:state.revision,kind:"volume-up")
        async let result=controller.execute(operation)
        async let reading=controller.refresh()
        let outcome=try await result;_ = await reading
        XCTAssertEqual(outcome.status,"succeeded")
        let peak=await fake.maximum;XCTAssertEqual(peak,1)
        let restored=try ReceiverController(client:DenonClient(http:fake),journalURL:url)
        let prior=try await restored.execute(operation);XCTAssertEqual(prior.status,"succeeded")
        let writes=await fake.writes;XCTAssertEqual(writes,["MVUP"])
    }
    func testFullStateNeedsFiveRequestsAndLiveStateTwo() async throws {
        let fake=FakeAVR(),(controller,_)=try make(fake)
        let state=await controller.refresh()
        XCTAssertTrue(state.errors.isEmpty,"\(state.errors)");XCTAssertEqual(state.zones["zone1"]?.volume,40);XCTAssertEqual(state.channels.first?.value,24)
        let full=await fake.requests;XCTAssertEqual(full,5)
        await fake.remoteCenter(30)
        let live=await controller.refreshLive(),total=await fake.requests
        XCTAssertEqual(total-full,2);XCTAssertEqual(live.channels.first?.value,30);XCTAssertEqual(live.sources.map(\.function),["CD"],"the rest of the last full state stays")
    }
    func testOneBrokenCommandDoesNotHideItsGroup() async throws {
        let fake=FakeAVR(),(controller,_)=try make(fake)
        await fake.fail("GetAllZoneMuteStatus")
        let state=await controller.refresh()
        XCTAssertEqual(Array(state.errors.keys),["get_all_zone_mute"]);XCTAssertEqual(state.zones["zone1"]?.volume,40)
        await fake.fail(nil)
        let recovered=await controller.refresh();XCTAssertTrue(recovered.errors.isEmpty);XCTAssertEqual(recovered.zones["zone1"]?.muted,false)
    }
    func testDirectControlIsLimitedAndBlockedWhileMeasuring() async throws {
        let fake=FakeAVR(),(controller,_)=try make(fake)
        let state=await controller.refresh()
        try await controller.control(.volume(1,45))
        do {try await controller.control(.volume(1,98.5));XCTFail("invalid volume sent")}catch{}
        _ = try await controller.beginMeasurement(id:UUID(),expectedRevision:state.revision)
        for command in [DenonCommand.volume(1,30),.setting("PSDYNEQ OFF"),.speakers(.distance("SW",250)),.soundMode(1),.mute(1,false),.power(1,true)] {
            do {try await controller.control(command);XCTFail("\(command) sent while measuring")}catch{}
        }
        try await controller.control(.mute(1,true))
        let writes=await fake.writes,interrupted=await controller.measurementStatus()?.interrupted
        XCTAssertEqual(writes,["MV45","MUON"]);XCTAssertEqual(interrupted,true)
    }
    func testListedModeIsPickedByNumber() async throws {
        let mock=MockAVR(source:"BD"),controller=try ReceiverController(client:DenonClient(http:mock),journalURL:FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("journal.json"))
        let state=await controller.refresh()
        XCTAssertEqual(state.zones["zone1"]?.source,"BD");XCTAssertEqual(state.sources.first{$0.name=="Media Player"}?.function,"MPLAY")
        let outcome=try await controller.execute(ReceiverOperation(expectedRevision:state.revision,kind:"surround",name:"Multi Ch Stereo"))
        XCTAssertEqual(outcome.status,"succeeded");XCTAssertEqual(outcome.state?.surround,"Multi Ch Stereo")
        XCTAssertEqual(state.signal,ReceiverSignal(format:"Dolby Atmos",carrier:"TrueHD",sampleRate:"48 kHz",channels:"7.1",soundMode:"Dolby Atmos",video:"4K24"))
        XCTAssertEqual(state.grid("get_active_speaker")[2].map{$0?.name},["TML","SL",nil,"SR","TMR"]);XCTAssertEqual(state.grid("get_input_signal")[0].map{$0?.active},[false,true,nil,false,false])
        try await controller.control(.source(1,"NET"));let idle=await controller.refreshLive().signal
        XCTAssertNil(idle.format);XCTAssertNil(idle.channels);XCTAssertNil(idle.video)
    }
    func testControlPortReportsEverySettingAndChange() async throws {
        actor Box {var report=ReceiverReport();func add(_ line:String) {report.apply(line)}}
        let mock=MockAVR(source:"MPLAY"),lines=MockLines(mock),box=Box(),controller=try ReceiverController(client:DenonClient(http:mock),journalURL:FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("journal.json"))
        let (stream,feed)=AsyncStream<String>.makeStream()
        await lines.open(onLine:{feed.yield($0)},onClose:{})
        await lines.ask(ReceiverReport.queries+ReceiverSpeakerSetup.queries)
        try await controller.control(.setting("PSBAS 52"))
        try await controller.control(.speakers(.crossover("ALL",100)),over:lines)
        feed.finish();for await line in stream {await box.add(line)}
        let report=await box.report
        for setting in ReceiverSetting.all {XCTAssertNotNil(report[setting].flatMap(setting.wire),setting.title)}
        XCTAssertEqual(report[ReceiverSetting.all.first{$0.key=="PSBAS "}!],"52");XCTAssertEqual(report.inputFormat,"3/2/.1");XCTAssertEqual(report.inputHDR,"Dolby Vision")
        XCTAssertEqual(report.speakers.crossovers["FRO"],80);XCTAssertEqual(report.speakers.sharedCrossover,100)
        XCTAssertEqual(report.speakers.installed.map(\.code),["FRO","CEN","SUA","SBK","FRH","TPM","RHE","SWF"]);XCTAssertEqual(report.speakers.installed.last?.channels,["SW"])
    }
    func testUnknownReplyNeverReplaysRelativeVolume() async throws {
        let fake=FakeAVR(),(controller,_)=try make(fake)
        let state=await controller.refresh();await fake.loseNextReply()
        let operation=ReceiverOperation(expectedRevision:state.revision,kind:"volume-up")
        let first=try await controller.execute(operation);XCTAssertEqual(first.status,"unknown")
        _ = try await controller.execute(operation)
        let writes=await fake.writes;XCTAssertEqual(writes.count,1)
    }
    func testMeasurementBlocksChangesButAllowsEmergencyAndRecordsInterruption() async throws {
        let fake=FakeAVR(),(controller,_)=try make(fake)
        let state=await controller.refresh(),id=UUID()
        _ = try await controller.beginMeasurement(id:id,expectedRevision:state.revision)
        do {_ = try await controller.execute(ReceiverOperation(expectedRevision:state.revision,kind:"volume-up"));XCTFail("measurement allowed write")}catch{}
        _ = try await controller.execute(ReceiverOperation(expectedRevision:state.revision,kind:"mute",enabled:true))
        let lease=try await controller.endMeasurement(id:id);XCTAssertTrue(lease.interrupted);XCTAssertNotNil(lease.after)
        let duplicate=try await controller.endMeasurement(id:id);XCTAssertEqual(duplicate.id,id)
    }
    /// The requests `src/avr/measurement.ts` makes around every AVR-bound measurement.
    func testMeasurementLeaseThroughTheServiceAPI() async throws {
        let (controller,_)=try make(FakeAVR()),service=ReceiverService(controller:controller,receiverID:"test")
        let revision=await controller.refresh().revision,lease=UUID().uuidString.lowercased(),format=ISO8601DateFormatter()
        func post(_ kind:String) async throws -> [String:Any] {
            let body:[String:Any]=["id":UUID().uuidString,"expectedRevision":revision,"kind":kind,"measurementId":lease,"createdAt":format.string(from:Date()),"expiresAt":format.string(from:Date().addingTimeInterval(9))]
            let reply=try await service.route(method:"POST",uri:"/api/operation",data:JSONSerialization.data(withJSONObject:body))
            return try XCTUnwrap((reply as? [String:Any])?["measurement"] as? [String:Any])
        }
        let begun=try await post("measurement-begin")
        XCTAssertEqual((begun["id"] as? String)?.lowercased(),lease);XCTAssertEqual(begun["interrupted"] as? Bool,false);XCTAssertNotNil(begun["before"])
        _ = try await post("measurement-renew")
        let ended=try await post("measurement-end")
        XCTAssertNotNil(ended["after"]);XCTAssertEqual(ended["interrupted"] as? Bool,false)
    }
    func testPhysicalRemoteChangeInterruptsMeasurement() async throws {
        let fake=FakeAVR(),(controller,_)=try make(fake)
        let state=await controller.refresh(),id=UUID()
        _ = try await controller.beginMeasurement(id:id,expectedRevision:state.revision)
        await fake.remoteCenter(26);_ = await controller.refresh()
        let lease=try await controller.endMeasurement(id:id);XCTAssertTrue(lease.interrupted)
    }
    func testExpiredAndStaleCommandsDoNotSend() async throws {
        let fake=FakeAVR(),(controller,_)=try make(fake)
        let state=await controller.refresh()
        for operation in [ReceiverOperation(expectedRevision:state.revision,kind:"volume-up",now:Date().addingTimeInterval(-20)),ReceiverOperation(expectedRevision:"wrong",kind:"volume-up")] {
            do {_ = try await controller.execute(operation);XCTFail("invalid operation sent")}catch{}
        }
        let writes=await fake.writes;XCTAssertTrue(writes.isEmpty)
    }
    func testPresetRestoresExactValueAndDetectsConflict() async throws {
        let fake=FakeAVR(),(controller,_)=try make(fake)
        await fake.remoteCenter(20)
        let state=await controller.refresh()
        let applied=try await controller.applyCenterBoost(id:UUID(),expectedRevision:state.revision);XCTAssertEqual(applied.status,"succeeded")
        await fake.remoteCenter(28)
        let changed=await controller.refresh()
        do {_ = try await controller.restorePreset(id:UUID(),expectedRevision:changed.revision);XCTFail("overwrote physical change")}catch{}
        let result=try await controller.restorePreset(id:UUID(),expectedRevision:changed.revision,resolveConflicts:true)
        XCTAssertEqual(result.status,"succeeded")
        let center=await fake.center;XCTAssertEqual(center,20)
    }
    func testPresetCannotExtendExpiredCallerDeadline() async throws {
        let fake=FakeAVR(),(controller,_)=try make(fake)
        let state=await controller.refresh()
        do {
            _ = try await controller.applyCenterBoost(id:UUID(),expectedRevision:state.revision,deadline:Date().addingTimeInterval(-1))
            XCTFail("expired preset executed")
        } catch {}
        let writes=await fake.writes;XCTAssertTrue(writes.isEmpty)
    }
}
