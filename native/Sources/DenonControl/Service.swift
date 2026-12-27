import Foundation

/// Encodes a receiver model as JSON-compatible values.
public func receiverJSON<T:Encodable>(_ value:T) throws -> Any {
    let encoder=JSONEncoder();encoder.dateEncodingStrategy = .iso8601
    return try JSONSerialization.jsonObject(with:encoder.encode(value),options:.fragmentsAllowed)
}
private func serviceObject(_ value:Any?)->[String:Any] {value as? [String:Any] ?? [:]}
private func serviceDate(_ value:Any?)->Date? {
    guard let s=value as? String else{return nil}
    let format=ISO8601DateFormatter();format.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
    return format.date(from:s) ?? ISO8601DateFormatter().date(from:s)
}

/// The receiver API used by the Mac loopback server and the iPhone app. Paths and bodies match `src/avr/client.ts`.
public final class ReceiverService:@unchecked Sendable {
    public let controller:ReceiverController
    public let receiverID:String
    public init(controller:ReceiverController,receiverID:String) {self.controller=controller;self.receiverID=receiverID}
    public func route(method:String,uri:String,data:Data) async throws -> Any {
        guard let url=URLComponents(string:"http://127.0.0.1"+uri),uri.hasPrefix("/api/"),uri.count<1024 else{throw DenonError.invalid("Invalid path")}
        let path=url.path
        if method == "GET" {
            if path=="/api/receivers" {return [["id":receiverID,"name":"AVR","mac_device_id":"local"]]}
            if path=="/api/catalog" {return try receiverJSON(DenonCatalog.shared)}
            if path=="/api/snapshot" {return try receiverJSON(await controller.diagnosticSnapshot())}
            if path=="/api/capabilities" {return try await controller.deviceInfo()}
            if path=="/api/diagnostic",let query=url.queryItems?.first(where:{$0.name=="method"})?.value {return try receiverJSON(await controller.read(query))}
            let state=await controller.refresh()
            switch path {
            case "/api/receivers/"+receiverID:
                return ["receiver_id":receiverID,"observed_at":ISO8601DateFormatter().string(from:state.observedAt),"received_at":ISO8601DateFormatter().string(from:state.observedAt),"revision":state.revision,"state":try receiverJSON(state),"measurement":try receiverJSON(await controller.measurementStatus()),"preset":try receiverJSON(await controller.preset())]
            case "/api/status":
                func fields(_ method:String,_ names:[String:String])->[String:Any] {names.mapValues {state.details[method]?[$0]?.value as Any? ?? NSNull()}}
                let volumes=state.zones.mapValues {zone -> [String:Any] in ["volume":zone.volume.map{$0-80} as Any? ?? NSNull(),"limit":zone.limit.map{$0-80} as Any? ?? NSNull(),"display_type":zone.displayType as Any? ?? NSNull(),"display_value":zone.displayValue as Any? ?? NSNull()]}
                return ["revision":state.revision,"state":try receiverJSON(state),"friendly_name":state.friendlyName ?? "","power":try receiverJSON(state.zones.mapValues(\.power)),"volume":volumes,"mute":try receiverJSON(state.zones.mapValues(\.muted)),"source":try receiverJSON(state.zones.mapValues(\.source)),"surround_mode":state.surround ?? "","audio":fields("get_audio_info",["input_mode":"inputmode","output":"output","signal":"signal","sound":"sound","sample_rate":"fs"]),"video":fields("get_video_info",["output":"videooutput","hdmi_in":"hdmisigin","hdmi_out":"hdmisigout"]),"input_signal":try receiverJSON(state.inputSignal),"active_speaker":try receiverJSON(state.activeSpeakers)]
            case "/api/sound-modes":return ["genre":state.genre as Any? ?? NSNull(),"modes":try receiverJSON(state.modes)]
            case "/api/sources":return ["sources":state.sources.filter(\.enabled).map{["name":$0.name,"func_name":$0.function,"display_name":$0.displayName ?? $0.name]}]
            case "/api/channel-levels":return ["channels":state.channels.map{["name":$0.name,"active":$0.active,"speaker_type":$0.speakerType as Any? ?? NSNull(),"level":$0.level as Any? ?? NSNull(),"value":$0.value as Any? ?? NSNull()]}]
            default:throw DenonError.invalid("Unknown endpoint")
            }
        }
        guard method == "POST" else{throw DenonError.invalid("Unsupported method")}
        var body=serviceObject(try JSONSerialization.jsonObject(with:data))
        guard let id=(body["id"] as? String).flatMap(UUID.init(uuidString:)),let revision=body["expectedRevision"] as? String else {throw DenonError.invalid("id and expectedRevision are required")}
        let aliases=["/api/power":"power","/api/volume":"volume","/api/volume/up":"volume-up","/api/volume/down":"volume-down","/api/mute":"mute","/api/source":"source","/api/surround":"surround","/api/channel-levels":"channel-levels"]
        let kind=path=="/api/operation" ? body["kind"] as? String:aliases[path]
        guard let kind else{throw DenonError.invalid("Unknown operation")}
        if body["enabled"] == nil,let state=body["state"] as? String {guard ["on","off","standby"].contains(state) else{throw DenonError.invalid("Use explicit on/off; toggle requires reading the current state")};body["enabled"]=state=="on"}
        body["value"]=body["value"] ?? body["level"];body["name"]=body["name"] ?? body["source"] ?? body["mode"]
        var operation=ReceiverOperation(id:id,expectedRevision:revision,kind:body["reset"] as? Bool==true ? "reset-channels":kind,zone:body["zone"] as? Int ?? 1,enabled:body["enabled"] as? Bool,value:body["value"] as? Double,name:body["name"] as? String,levels:body["levels"] as? [String:Int])
        guard let created=serviceDate(body["createdAt"]),let expires=serviceDate(body["expiresAt"]) else{throw DenonError.invalid("createdAt and expiresAt are required")}
        guard expires>Date(),expires.timeIntervalSince(created)<=10,created.timeIntervalSinceNow<=2 else{throw DenonError.invalid("Expired operation")}
        switch kind {
        case "read":return ["status":"succeeded","observation":try receiverJSON(await controller.read(body["method"] as? String ?? ""))]
        case "snapshot":let snapshot=try await controller.diagnosticSnapshot();return ["status":snapshot.complete ? "succeeded":"partial","snapshot":try receiverJSON(snapshot)]
        case "center-boost":return try receiverJSON(await controller.applyCenterBoost(id:id,expectedRevision:revision,deadline:expires))
        case "restore-preset":return try receiverJSON(await controller.restorePreset(id:id,expectedRevision:revision,resolveConflicts:body["resolveConflicts"] as? Bool ?? false,deadline:expires))
        case "import-preset":guard let saved=body["saved"] as? [String:Int] else{throw DenonError.invalid("Missing preset")};return try receiverJSON(await controller.importLegacyPreset(id:id,saved:saved,expectedRevision:revision))
        case "measurement-begin","measurement-renew","measurement-end":
            guard let lease=(body["measurementId"] as? String).flatMap(UUID.init(uuidString:)) else{throw DenonError.invalid("Missing measurementId")}
            let measurement=kind=="measurement-begin" ? try await controller.beginMeasurement(id:lease,expectedRevision:revision):kind=="measurement-renew" ? try await controller.renewMeasurement(id:lease):try await controller.endMeasurement(id:lease)
            return ["status":"succeeded","measurement":try receiverJSON(measurement)]
        default:break
        }
        operation.createdAt=created;operation.expiresAt=expires
        return try receiverJSON(await controller.execute(operation))
    }
}
