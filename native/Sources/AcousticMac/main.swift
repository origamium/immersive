import Foundation
import AcousticCore
import AcousticTransport
import AppKit
import DenonControl

func jsonObject<T:Encodable>(_ value:T) throws -> Any {try JSONSerialization.jsonObject(with:JSONEncoder().encode(value))}
func cli() async throws {
    let args=Array(CommandLine.arguments.dropFirst())
    if args.first=="avr",args.count>=2,["serve","mock-serve"].contains(args[1]) {
        let settings=UserDefaults(suiteName:"app.immersive.acoustic.mac")!
        let id=args[1]=="mock-serve" ? "00000000-0000-4000-8000-000000000001":settings.string(forKey:"avrReceiverID") ?? UUID().uuidString
        let http:any DenonHTTP
        if args[1]=="mock-serve" {http=MockAVR()}
        else {guard args.count>=3 else{throw TransportError.message("avr serve <private-connection.json>")};let connection=dictionary(try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:args[2]))));http=try DenonHTTPTransport(host:connection["host"] as? String ?? "",certificateFingerprint:connection["certificateFingerprint"] as? String)}
        let directory=FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("AcousticLab/receivers/\(id)")
        let controller=try ReceiverController(client:DenonClient(http:http),journalURL:directory.appendingPathComponent("journal.json"))
        let api=try ReceiverAPI(controller:controller,receiverID:id,testToken:args[1]=="mock-serve" ? ProcessInfo.processInfo.environment["IMMERSIVE_AVR_TEST_TOKEN"]:nil);try api.start()
        print(args[1]=="mock-serve" ? "SIMULATOR: no hardware. Authenticated API on 127.0.0.1:8765":"AVR service ready on 127.0.0.1:8765; initial traffic is read-only")
        fflush(stdout)
        while !Task.isCancelled {_ = await controller.refresh();try await Task.sleep(for:.seconds(5))}
        api.stop();return
    }
    if args.first=="avr",args.count>=2 {
        guard let token=Keychain.read("avr-loopback").flatMap({String(data:$0,encoding:.utf8)}) else{throw TransportError.message("Mac CompanionでAVRを開始してください")}
        let path=args[1]=="status" ? "/api/status":args[1]=="snapshot" ? "/api/snapshot":args[1]=="catalog" ? "/api/catalog":"/api/operation"
        var request=URLRequest(url:URL(string:"http://127.0.0.1:8765"+path)!,timeoutInterval:120)
        request.setValue("Bearer "+token,forHTTPHeaderField:"Authorization")
        if path=="/api/operation" {guard args.count>=3 else{throw TransportError.message("avr operation <operation.json>")};request.httpMethod="POST";request.httpBody=try Data(contentsOf:URL(fileURLWithPath:args[2]));request.setValue("application/json",forHTTPHeaderField:"Content-Type")}
        let (data,response)=try await URLSession.shared.data(for:request)
        guard (response as? HTTPURLResponse)?.statusCode==200 else{throw TransportError.message(String(decoding:data,as:UTF8.self))}
        print(String(decoding:data,as:UTF8.self));return
    }
    if args.first=="generate",args.count>=2 {
        var c=SweepConfiguration()
        if args.count>=4 {guard let from=Double(args[2]),let to=Double(args[3]) else{throw AcousticError.invalid("generate <wav> [startHz endHz]")};c.startHz=from;c.endHz=to}
        try Wave(sampleRate:c.sampleRate,samples:Stimulus(c).samples).encoded().write(to:URL(fileURLWithPath:args[1]));print("Generated a low-level synchronized sweep. No sound was played.");return
    }
    if args.first=="analyze",args.count>=3 {
        let wave=try Wave.read(Data(contentsOf:URL(fileURLWithPath:args[1])))
        let result=Analyzer.analyzeImpulse(wave.samples,sampleRate:wave.sampleRate)
        let data=try jsonData(["version":Analyzer.version,"sampleRate":wave.sampleRate,"response":try jsonObject(result.response),"decay":try jsonObject(result.decay),"waterfall":try jsonObject(result.waterfall),"qualityReasons":result.reasons]);try data.write(to:URL(fileURLWithPath:args[2]));return
    }
    if args.first=="devices" {print(String(data:try jsonData(AudioDevice.all().map{$0.report.merging(["inputChannels":$0.inputChannels]){_,new in new}}),encoding:.utf8)!);return}
    if args.first=="record",args.count>=4 {
        guard let input=AudioDevice.all().first(where:{$0.uid==args[1] && $0.inputChannels>0}),let seconds=Double(args[2]),seconds>0,seconds<=120 else{throw AcousticError.invalid("record requires an input UID and 1–120 seconds")}
        let recorder=NativeInput();try await recorder.start(deviceID:input.id,url:URL(fileURLWithPath:args[3]));try await Task.sleep(for:.seconds(seconds));recorder.stop();if let error=recorder.error{throw AcousticError.invalid(error)};print("Recorded \(recorder.frames) frames at \(recorder.rate) Hz.");return
    }
    print("""
    Acoustic Lab
      (no arguments)                            Open Mac companion
      avr serve <private-connection.json>        Run AVR service without GUI
      avr mock-serve                             Explicit simulator; never measurement evidence
      avr status|snapshot|catalog               Read through the running Mac AVR service
      avr operation <operation.json>            Authenticated, revision-checked AVR operation
      devices                                   Inspect CoreAudio capabilities
      generate <wav> [startHz endHz]            Write a 48 kHz ESS + timing markers
      analyze <ir.wav> <analysis.json>            Analyze imported mono IR
      record <input-uid> <seconds> <wav>          Native unprocessed capture (channel 1)
    Measurements are recorded and analysed in the iPhone app; this Mac controls the AVR and HomeKit.
    """)
}
if CommandLine.arguments.count==1 {MainActor.assumeIsolated {let app=NSApplication.shared;app.setActivationPolicy(.regular);let delegate=CompanionDelegate();app.delegate=delegate;app.run()}}
else {Task {do{try await cli();exit(0)}catch{fputs("\(error.localizedDescription)\n",stderr);exit(1)}};RunLoop.main.run()}
