import XCTest
@testable import DenonControl
private struct MalformedReplyAVR:DenonHTTP {
    func request(port:Int,path:String,body:Data?) async throws -> Data {Data("<rx><CMD ERR></rx>".utf8)}
}
final class ProtocolTests:XCTestCase {
    func testFailedDiagnosticRetainsReceivedXML() async throws {
        let controller=try ReceiverController(client:DenonClient(http:MalformedReplyAVR()),journalURL:FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("journal.json"))
        let result=try await controller.diagnosticSnapshot()
        XCTAssertFalse(result.complete)
        XCTAssertFalse(result.errors.isEmpty)
        XCTAssertEqual(result.observations.last?.raw,"<rx><CMD ERR></rx>")
        XCTAssertEqual(result.observations.last?.method,DenonCatalog.shared.commands.first?.method)
    }
    func testArchivedAvconVolumeAndChannelResponses() throws {
        func fixture(_ name:String) throws -> DenonControl.XMLNode {
            let url=try XCTUnwrap(Bundle.module.url(forResource:name,withExtension:"xml",subdirectory:"Fixtures"))
            return try XMLNode.parse(Data(contentsOf:url))
        }
        var state=ReceiverState()
        state.apply("get_all_zone_volume",try fixture("GetAllZoneVolume"))
        XCTAssertEqual(state.zones["zone1"]?.volume,33.5)
        XCTAssertEqual(state.zones["zone1"]?.limit,70)
        XCTAssertEqual(state.zones["zone2"]?.volume,40)
        XCTAssertNil(state.zones["zone3"]?.volume)
        XCTAssertEqual(try DenonCommand.volume(1,XCTUnwrap(state.zones["zone1"]?.volume)).wire(),"MV335")
        state.apply("get_channel_levels",try fixture("GetChLevel"))
        XCTAssertEqual(state.channels.first?.name,"C")
        XCTAssertEqual(state.channels.first?.value,24)
        XCTAssertEqual(state.channels.first?.speakerType,2)
        XCTAssertEqual(state.channels.first?.level,"0.0dB")
        state.apply("get_all_zone_power",try fixture("GetAllZonePowerStatus"))
        XCTAssertEqual(state.zones["zone2"]?.power,"STANDBY")
    }
    func testProtocolEncoding() throws {
        XCTAssertEqual(try DenonCommand.volume(1,45.5).wire(),"MV455")
        XCTAssertEqual(try DenonCommand.volume(3,0).wire(),"Z300")
        XCTAssertEqual(try DenonCommand.volume(2,40).wire(),"Z240");XCTAssertThrowsError(try DenonCommand.volume(2,40.5).wire())
        XCTAssertEqual(try DenonCommand.channel("C",24).wire(),"CVC 50")
        XCTAssertEqual(try DenonCommand.channel("C",30).wire(),"CVC 53")
        XCTAssertThrowsError(try DenonCommand.volume(1,.nan).wire())
        XCTAssertThrowsError(try DenonCommand.volume(1,12.3).wire())
        XCTAssertThrowsError(try DenonCommand.power(4,true).wire())
        XCTAssertThrowsError(try DenonCommand.source(1,"BD\rPWON").wire())
        XCTAssertThrowsError(try DenonCommand.channel("C",49).wire())
    }
    private func setting(_ key:String)->ReceiverSetting {ReceiverSetting.all.first{$0.key==key}!}
    func testSettingsWriteWhatTheReceiverReports() throws {
        XCTAssertEqual(setting("PSSWL ").number("485"),-1.5);XCTAssertEqual(setting("PSSWL ").token(-1.5),"485");XCTAssertEqual(setting("PSSWL ").wire("485"),"PSSWL 485")
        XCTAssertNil(setting("PSSWL ").wire("483"));XCTAssertNil(setting("PSSWL ").wire("63"));XCTAssertNil(setting("PSBAS ").wire("505"))
        XCTAssertEqual(setting("PSLFE ").number("07"),-7);XCTAssertEqual(setting("PSLFE ").token(0),"00");XCTAssertEqual(setting("PSDELAY ").wire("045"),"PSDELAY 045")
        XCTAssertNil(setting("PSMULTEQ:").wire("AUDYSSEY\rPWSTANDBY"));XCTAssertEqual(setting("PSMULTEQ:").query,"PSMULTEQ: ?")
        XCTAssertEqual(Set(ReceiverSetting.all.map(\.id)).count,ReceiverSetting.all.count);XCTAssertEqual(Set(ReceiverReport.queries).count,ReceiverReport.queries.count)
        XCTAssertEqual(try DenonCommand.setting("PSDIL 485").wire(),"PSDIL 485");XCTAssertThrowsError(try DenonCommand.setting("PWSTANDBY").wire());XCTAssertThrowsError(try DenonCommand.setting("PSDYNEQ ?").wire())
    }
    func testControlPortLines() throws {
        var report=ReceiverReport()
        for line in ["PSTONE CTRL OFF","PSDIL ON","PSDIL 485","PSCINEMA EQ.OFF","VSMONIAUTO","SLP028","SSVCTZMALIM 070","SSVCTZMAPON 30","SSINFAISFOR 3/4/.1","SSINFSIGHDR I --- ","SSINFSIGHDR O HDR10","SSSPCSBK 2SP","SSSPCSBK SMA","SSSPCFRO LAR","SSSPCSWF 1SP","SSCFR ALL","SSCFRALL 090","SSCFRSBK 080","SSCFR END","SSSDESTP 02M","SSSDESBL 0253","SSSDESB 0250","SSSDE END","SSLEVSBL 485","SSLEV END","MV455","PSXYZ ON"] {report.apply(line)}
        XCTAssertEqual(report[setting("PSTONE CTRL ")],"OFF");XCTAssertEqual(report[setting("SLP")],"028");XCTAssertEqual(report[setting("SSVCTZMALIM ")],"070")
        XCTAssertEqual(ReceiverSetting.all.filter{$0.key=="PSDIL "}.map{s in report[s].flatMap{s.text($0)}},["オン","-1.5 dB"])
        XCTAssertEqual(ReceiverSetting.all.filter{$0.key=="PSDIL "}.map{report[$0]},["ON","485"]);report.apply("PSDIL OFF");XCTAssertEqual(ReceiverSetting.all.filter{$0.key=="PSDIL "}.map{report[$0]},["OFF","485"])
        XCTAssertEqual(report.inputFormat,"3/4/.1");XCTAssertEqual(report.inputHDR,"");XCTAssertEqual(report.outputHDR,"HDR10")
        XCTAssertFalse(report.apply("MV455"));report.apply("SSINFAISFOR  / /.0");XCTAssertEqual(report.inputFormat,"")
        let speakers=report.speakers
        XCTAssertEqual(speakers.crossover(of:"SBL"),90);XCTAssertNil(speakers.crossover(of:"FL"),"large speakers get the full range")
        XCTAssertEqual(speakers.distances["SBL"],253);XCTAssertEqual(speakers.levels["SBL"],-1.5);XCTAssertFalse(speakers.distanceInFeet)
        XCTAssertEqual(speakers.installed.map{$0.channels},[["SBL"]],"SB is listed but the receiver has a pair")
    }
    func testSpeakerSetupChangesUndoAnEdit() throws {
        var before=ReceiverSpeakerSetup()
        for line in ["SSSPCSBK SMA","SSCFR ALL","SSCFRALL 080","SSCFRSBK 100","SSSDESTP 02M","SSSDESW 0300","SSLEVSW 50"] {_ = before.apply(line)}
        var after=before
        for line in ["SSCFR IDV","SSCFRSBK 120","SSSDESW 0085","SSLEVSW 435"] {_ = after.apply(line)}
        XCTAssertEqual(try after.changes(to:before).map{try $0.wire()},["SSCFR ALL","SSSDESW 0300","SSLEVSW 50"])
        XCTAssertEqual(try before.changes(to:after).map{try $0.wire()},["SSCFR IDV","SSCFRSBK 120","SSSDESW 0085","SSLEVSW 435"])
        XCTAssertEqual(before.longestDistance,1800);_ = before.apply("SSSDESTP 01F");XCTAssertEqual(before.longestDistance,6000)
        for change in [ReceiverSpeakerSetup.Change.crossover("SBK",85),.distance("SW",6100),.level("SW",0.3),.size("SW PW",large:true)] {XCTAssertThrowsError(try change.wire())}
    }
    func testCatalogAndNewlines() throws {
        XCTAssertEqual(DenonCatalog.shared.commands.count,50)
        XCTAssertEqual(DenonCatalog.shared.queries.count,78)
        let q=try DenonCatalog.shared.query("get_audyssey")
        XCTAssertTrue(queryBody(q).contains("\n<cmd id=\"3\">\n"))
        XCTAssertTrue(queryBody(q).contains("audysseylfc"))
        XCTAssertThrowsError(try DenonCatalog.shared.query("arbitrary"))
        XCTAssertNil(DenonCatalog.shared.setupTypes["speakers"]?["15"])
    }
    func testXMLKeepsControlAndRejectsErrors() throws {
        let r=try XMLNode.parse(Data("<rx><cmd><list><param name=\"fs\" control=\"0\">48 kHz   </param></list></cmd></rx>".utf8))
        XCTAssertEqual(r.descendants("param")[0].value,"48 kHz")
        XCTAssertEqual(r.descendants("param")[0].attributes["control"],"0")
        for s in ["<rx/>","<rx><error>3</error></rx>","<rx><CMD ERR></rx>","<!DOCTYPE x><x/>"] {XCTAssertThrowsError(try XMLNode.parse(Data(s.utf8)))}
    }
    func testMissingStateIsNotZero() throws {
        var s=ReceiverState();s.apply("get_all_zone_volume",try XMLNode.parse(Data("<rx><cmd><zone1><volume>-34.5</volume></zone1></cmd></rx>".utf8)))
        XCTAssertEqual(s.zones["zone1"]?.volume,45.5)
        XCTAssertNil(s.zones["zone2"]?.volume)
        s.apply("get_all_zone_volume",try XMLNode.parse(Data("<rx><cmd><zone1><volume>--</volume></zone1></cmd></rx>".utf8)));XCTAssertEqual(s.zones["zone1"]?.volume,0,"silence")
        let revision=s.revision;s.observedAt=Date(timeIntervalSinceNow:10);XCTAssertEqual(s.revision,revision)
    }
}
