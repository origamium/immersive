import Foundation
import Security
import NIO
import NIOHTTP1
import DenonControl
import AcousticTransport

/// Authenticated loopback only, for a browser on this Mac. The iPhone app runs the same ReceiverService itself.
final class ReceiverAPI {
    let controller:ReceiverController
    let receiverID:String
    let token:String
    let service:ReceiverService
    private let group=MultiThreadedEventLoopGroup(numberOfThreads:1)
    private var channel:Channel?
    var homeKitInfo:(@Sendable () async -> [String:Any])?
    init(controller:ReceiverController,receiverID:String,testToken:String?=nil) throws {
        self.controller=controller;self.receiverID=receiverID;service=ReceiverService(controller:controller,receiverID:receiverID)
        if let testToken {guard testToken.utf8.count>=32 else{throw DenonError.invalid("Invalid simulator token")};token=testToken}
        else if let data=Keychain.read("avr-loopback"),let token=String(data:data,encoding:.utf8) {self.token=token}
        else {var bytes=[UInt8](repeating:0,count:32);guard SecRandomCopyBytes(kSecRandomDefault,bytes.count,&bytes)==errSecSuccess else{throw DenonError.invalid("乱数を生成できません")};token=Data(bytes).base64EncodedString();try Keychain.write(Data(token.utf8),account:"avr-loopback")}
    }
    func start() throws {
        channel=try ServerBootstrap(group:group).serverChannelOption(ChannelOptions.backlog,value:16)
            .childChannelInitializer {channel in channel.pipeline.configureHTTPServerPipeline(withErrorHandling:true).flatMap {channel.pipeline.addHandler(ReceiverHTTPHandler(api:self))}}
            .bind(host:"127.0.0.1",port:8765).wait()
    }
    func stop() {try? channel?.close().wait();channel=nil;try? group.syncShutdownGracefully()}
    func authorized(_ value:String?) -> Bool {
        let actual=Array((value ?? "").utf8),expected=Array(("Bearer "+token).utf8)
        guard actual.count==expected.count else{return false};return zip(actual,expected).reduce(UInt8(0)){$0 | ($1.0 ^ $1.1)}==0
    }
    func route(method:HTTPMethod,uri:String,data:Data) async throws -> Any {
        if method == .GET,uri=="/api/homekit" {return await homeKitInfo?() ?? ["enabled":false]}
        return try await service.route(method:method == .GET ? "GET":method == .POST ? "POST":"OTHER",uri:uri,data:data)
    }
}
private final class ReceiverHTTPHandler:ChannelInboundHandler {
    typealias InboundIn=HTTPServerRequestPart
    typealias OutboundOut=HTTPServerResponsePart
    let api:ReceiverAPI
    var head:HTTPRequestHead?
    var bytes=Data()
    var finished=false
    var corsOrigin:String?
    init(api:ReceiverAPI){self.api=api}
    func channelRead(context:ChannelHandlerContext,data:NIOAny) {
        guard !finished else{return}
        switch unwrapInboundIn(data) {
        case .head(let head):
            guard head.headers["host"].count==1,["127.0.0.1:8765","localhost:8765"].contains(head.headers.first(name:"host") ?? "") else {respond(context,.forbidden,Data());return}
            if let origin=head.headers.first(name:"origin") {
                guard ["http://127.0.0.1:5173","http://localhost:5173","http://127.0.0.1:5187","http://localhost:5187"].contains(origin) else {respond(context,.forbidden,Data());return}
                corsOrigin=origin
            }
            if head.method == .OPTIONS {respond(context,.noContent,Data());return}
            guard api.authorized(head.headers.first(name:"authorization")) else {respond(context,.unauthorized,Data());return}
            self.head=head
        case .body(var buffer):
            guard bytes.count+buffer.readableBytes<=65536 else{respond(context,.payloadTooLarge,Data());return}
            if let data=buffer.readBytes(length:buffer.readableBytes){bytes.append(contentsOf:data)}
        case .end:
            guard let head else{return};finished=true;let body=bytes
            Task {
                let status:HTTPResponseStatus,result:Data
                do {
                    if head.uri=="/api/homekit/qr.svg" {let info=await api.homeKitInfo?();guard let svg=info?["svg"] as? String,!svg.isEmpty else{throw DenonError.invalid("ペアリング用QRは利用できません")};result=Data(svg.utf8)}
                    else {result=try jsonData(await api.route(method:head.method,uri:head.uri,data:body))};status = .ok
                }
                catch {result=(try? jsonData(["error":error.localizedDescription])) ?? Data();status = .conflict}
                context.eventLoop.execute{self.respond(context,status,result)}
            }
        }
    }
    func errorCaught(context:ChannelHandlerContext,error:Error){context.close(promise:nil)}
    private func respond(_ context:ChannelHandlerContext,_ status:HTTPResponseStatus,_ data:Data) {
        finished=true
        var headers=HTTPHeaders([("Content-Type",head?.uri=="/api/homekit/qr.svg" && status == .ok ? "image/svg+xml":"application/json"),("Content-Length",String(data.count)),("Cache-Control","no-store"),("Connection","close")])
        if let corsOrigin {headers.add(name:"Access-Control-Allow-Origin",value:corsOrigin);headers.add(name:"Vary",value:"Origin");headers.add(name:"Access-Control-Allow-Methods",value:"GET, POST, OPTIONS");headers.add(name:"Access-Control-Allow-Headers",value:"Authorization, Content-Type")}
        context.write(wrapOutboundOut(.head(HTTPResponseHead(version:.http1_1,status:status,headers:headers))),promise:nil)
        var buffer=context.channel.allocator.buffer(capacity:data.count);buffer.writeBytes(data)
        context.write(wrapOutboundOut(.body(.byteBuffer(buffer))),promise:nil)
        context.writeAndFlush(wrapOutboundOut(.end(nil))).whenComplete{_ in context.close(promise:nil)}
    }
}
