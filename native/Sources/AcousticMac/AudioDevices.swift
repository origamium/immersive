import Foundation
import CoreAudio
import AudioToolbox
import AcousticCore

func checkAudio(_ status:OSStatus,_ action:String) throws {if status != noErr {throw AcousticError.invalid("\(action): CoreAudio \(status)")}}
struct AudioDevice:Identifiable {
    let id:AudioDeviceID;let name:String;let uid:String;let outputChannels:Int;let inputChannels:Int;let rate:Double;let rates:[Double];let physicalBits:Int?
    static func scalar<T>(_ id:AudioObjectID,_ selector:AudioObjectPropertySelector,_ initial:T,scope:AudioObjectPropertyScope=kAudioObjectPropertyScopeGlobal)->T {
        var value=initial,addr=AudioObjectPropertyAddress(mSelector:selector,mScope:scope,mElement:kAudioObjectPropertyElementMain),size=UInt32(MemoryLayout<T>.size)
        _=AudioObjectGetPropertyData(id,&addr,0,nil,&size,&value);return value
    }
    static func channels(_ id:AudioDeviceID,_ scope:AudioObjectPropertyScope)->Int {
        var addr=AudioObjectPropertyAddress(mSelector:kAudioDevicePropertyStreamConfiguration,mScope:scope,mElement:kAudioObjectPropertyElementMain),size:UInt32=0
        guard AudioObjectGetPropertyDataSize(id,&addr,0,nil,&size)==noErr,size>0 else{return 0};let pointer=UnsafeMutableRawPointer.allocate(byteCount:Int(size),alignment:MemoryLayout<AudioBufferList>.alignment);defer{pointer.deallocate()}
        guard AudioObjectGetPropertyData(id,&addr,0,nil,&size,pointer)==noErr else{return 0};return UnsafeMutableAudioBufferListPointer(pointer.assumingMemoryBound(to:AudioBufferList.self)).reduce(0){$0+Int($1.mNumberChannels)}
    }
    static func all()->[AudioDevice] {
        var addr=AudioObjectPropertyAddress(mSelector:kAudioHardwarePropertyDevices,mScope:kAudioObjectPropertyScopeGlobal,mElement:kAudioObjectPropertyElementMain),size:UInt32=0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject),&addr,0,nil,&size)==noErr else{return []}
        var ids=[AudioDeviceID](repeating:0,count:Int(size)/4);_=AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject),&addr,0,nil,&size,&ids)
        return ids.map {id in
            let name=scalar(id,kAudioObjectPropertyName,"Unknown" as CFString) as String,uid=scalar(id,kAudioDevicePropertyDeviceUID,"" as CFString) as String,rate=scalar(id,kAudioDevicePropertyNominalSampleRate,0.0)
            var property=AudioObjectPropertyAddress(mSelector:kAudioDevicePropertyAvailableNominalSampleRates,mScope:kAudioObjectPropertyScopeGlobal,mElement:kAudioObjectPropertyElementMain),bytes:UInt32=0
            _=AudioObjectGetPropertyDataSize(id,&property,0,nil,&bytes);var ranges=[AudioValueRange](repeating:AudioValueRange(),count:Int(bytes)/MemoryLayout<AudioValueRange>.size)
            _=AudioObjectGetPropertyData(id,&property,0,nil,&bytes,&ranges)
            let common=[44100.0,48000,88200,96000,176400,192000,352800,384000].filter{r in ranges.contains{r >= $0.mMinimum && r <= $0.mMaximum}}
            var streamProperty=AudioObjectPropertyAddress(mSelector:kAudioDevicePropertyStreams,mScope:kAudioDevicePropertyScopeOutput,mElement:kAudioObjectPropertyElementMain),streamBytes:UInt32=0
            _=AudioObjectGetPropertyDataSize(id,&streamProperty,0,nil,&streamBytes);var streams=[AudioStreamID](repeating:0,count:Int(streamBytes)/4);_=AudioObjectGetPropertyData(id,&streamProperty,0,nil,&streamBytes,&streams)
            let format=streams.first.map{scalar($0,kAudioStreamPropertyPhysicalFormat,AudioStreamBasicDescription())}
            return AudioDevice(id:id,name:name,uid:uid,outputChannels:channels(id,kAudioDevicePropertyScopeOutput),inputChannels:channels(id,kAudioDevicePropertyScopeInput),rate:rate,rates:common,physicalBits:format.map{Int($0.mBitsPerChannel)})
        }
    }
    var report:[String:Any] {["schemaVersion":1,"deviceId":uid,"name":name,"platform":"macOS","requestedRate":NSNull(),"actualRate":rate,"channels":outputChannels,"physicalBits":physicalBits as Any? ?? NSNull(),"supportedRates":rates,"verification":"api","notes":["CoreAudioで取得した現在値。接続先・チャンネル順・ビット完全性は実機で別途検証。"]]}
}
