import Foundation

public enum UPnPDeviceXML {
    public static func description(name: String, serverID: String, rendererID: String, enableServer: Bool, enableRenderer: Bool) -> Data {
        func device(role: String, id: String, embedded: String = "") -> String {
            let server = role == "server"
            let services = (server ? ["ContentDirectory", "ConnectionManager"] : ["AVTransport", "RenderingControl", "ConnectionManager"]).map { service in
                let path = "/upnp/\(role)/\(service)"
                return "<service><serviceType>urn:schemas-upnp-org:service:\(service):1</serviceType><serviceId>urn:upnp-org:serviceId:\(service)</serviceId><SCPDURL>\(path)/scpd.xml</SCPDURL><controlURL>\(path)/control</controlURL><eventSubURL>\(path)/event</eventSubURL></service>"
            }.joined()
            return "<device><deviceType>urn:schemas-upnp-org:device:\(server ? "MediaServer" : "MediaRenderer"):1</deviceType><friendlyName>\(escapeXML(name))</friendlyName><manufacturer>IINA DLNA</manufacturer><modelName>IINA DLNA</modelName><UDN>\(escapeXML(id))</UDN><serviceList>\(services)</serviceList>\(embedded)</device>"
        }
        let renderer = enableRenderer ? device(role:"renderer", id:rendererID) : ""
        let devices = enableServer ? device(role:"server", id:serverID, embedded:renderer.isEmpty ? "" : "<deviceList>\(renderer)</deviceList>") : renderer
        return Data("<?xml version=\"1.0\" encoding=\"utf-8\"?><root xmlns=\"urn:schemas-upnp-org:device-1-0\"><specVersion><major>1</major><minor>0</minor></specVersion>\(devices)</root>".utf8)
    }

    private struct Variable {
        let name: String
        let type: String
        var evented = false
        var allowed: [String] = []
        var range: (Int, Int)? = nil
    }
    private struct Action {
        let name: String
        let inputs: [(String, String)]
        let outputs: [(String, String)]
        init(_ name: String, _ inputs: [(String, String)] = [], _ outputs: [(String, String)] = []) {
            self.name = name; self.inputs = inputs; self.outputs = outputs
        }
    }
    public static func scpd(service: String) -> Data? {
        var variables: [Variable] = []
        var actions: [Action] = []
        let instance = [("InstanceID", "A_ARG_TYPE_InstanceID")]
        let channel = instance + [("Channel", "A_ARG_TYPE_Channel")]
        switch service {
        case "ContentDirectory":
            variables = [Variable(name:"SearchCapabilities",type:"string"), Variable(name:"SortCapabilities",type:"string"), Variable(name:"SystemUpdateID",type:"ui4",evented:true), Variable(name:"A_ARG_TYPE_ObjectID",type:"string"), Variable(name:"A_ARG_TYPE_BrowseFlag",type:"string",allowed:["BrowseMetadata","BrowseDirectChildren"]), Variable(name:"A_ARG_TYPE_Filter",type:"string"), Variable(name:"A_ARG_TYPE_Index",type:"ui4"), Variable(name:"A_ARG_TYPE_Count",type:"ui4"), Variable(name:"A_ARG_TYPE_SortCriteria",type:"string"), Variable(name:"A_ARG_TYPE_Result",type:"string"), Variable(name:"A_ARG_TYPE_UpdateID",type:"ui4")]
            actions = [Action("GetSearchCapabilities",[],[("SearchCaps","SearchCapabilities")]), Action("GetSortCapabilities",[],[("SortCaps","SortCapabilities")]), Action("GetSystemUpdateID",[],[("Id","SystemUpdateID")]), Action("Browse",[("ObjectID","A_ARG_TYPE_ObjectID"),("BrowseFlag","A_ARG_TYPE_BrowseFlag"),("Filter","A_ARG_TYPE_Filter"),("StartingIndex","A_ARG_TYPE_Index"),("RequestedCount","A_ARG_TYPE_Count"),("SortCriteria","A_ARG_TYPE_SortCriteria")],[("Result","A_ARG_TYPE_Result"),("NumberReturned","A_ARG_TYPE_Count"),("TotalMatches","A_ARG_TYPE_Count"),("UpdateID","A_ARG_TYPE_UpdateID")])]
        case "ConnectionManager":
            variables = [Variable(name:"SourceProtocolInfo",type:"string",evented:true), Variable(name:"SinkProtocolInfo",type:"string",evented:true), Variable(name:"CurrentConnectionIDs",type:"string",evented:true), Variable(name:"A_ARG_TYPE_ConnectionID",type:"i4"), Variable(name:"A_ARG_TYPE_RcsID",type:"i4"), Variable(name:"A_ARG_TYPE_AVTransportID",type:"i4"), Variable(name:"A_ARG_TYPE_ProtocolInfo",type:"string"), Variable(name:"A_ARG_TYPE_ConnectionManager",type:"string"), Variable(name:"A_ARG_TYPE_Direction",type:"string",allowed:["Input","Output"]), Variable(name:"A_ARG_TYPE_ConnectionStatus",type:"string",allowed:["OK","ContentFormatMismatch","InsufficientBandwidth","UnreliableChannel","Unknown"])]
            actions = [Action("GetProtocolInfo",[],[("Source","SourceProtocolInfo"),("Sink","SinkProtocolInfo")]), Action("GetCurrentConnectionIDs",[],[("ConnectionIDs","CurrentConnectionIDs")]), Action("GetCurrentConnectionInfo",[("ConnectionID","A_ARG_TYPE_ConnectionID")],[("RcsID","A_ARG_TYPE_RcsID"),("AVTransportID","A_ARG_TYPE_AVTransportID"),("ProtocolInfo","A_ARG_TYPE_ProtocolInfo"),("PeerConnectionManager","A_ARG_TYPE_ConnectionManager"),("PeerConnectionID","A_ARG_TYPE_ConnectionID"),("Direction","A_ARG_TYPE_Direction"),("Status","A_ARG_TYPE_ConnectionStatus")])]
        case "RenderingControl":
            variables = [Variable(name:"LastChange",type:"string",evented:true), Variable(name:"A_ARG_TYPE_InstanceID",type:"ui4"), Variable(name:"A_ARG_TYPE_Channel",type:"string",allowed:["Master"]), Variable(name:"Volume",type:"ui2",range:(0,100)), Variable(name:"Mute",type:"boolean"), Variable(name:"PresetNameList",type:"string")]
            actions = [Action("ListPresets",instance,[("CurrentPresetNameList","PresetNameList")]), Action("GetVolume",channel,[("CurrentVolume","Volume")]), Action("SetVolume",channel + [("DesiredVolume","Volume")]), Action("GetMute",channel,[("CurrentMute","Mute")]), Action("SetMute",channel + [("DesiredMute","Mute")])]
        case "AVTransport":
            variables = [Variable(name:"LastChange",type:"string",evented:true), Variable(name:"A_ARG_TYPE_InstanceID",type:"ui4"), Variable(name:"AVTransportURI",type:"uri"), Variable(name:"AVTransportURIMetaData",type:"string"), Variable(name:"NextAVTransportURI",type:"uri"), Variable(name:"NextAVTransportURIMetaData",type:"string"), Variable(name:"NumberOfTracks",type:"ui4"), Variable(name:"CurrentMediaDuration",type:"string"), Variable(name:"PlaybackStorageMedium",type:"string",allowed:["NETWORK","NONE","UNKNOWN"]), Variable(name:"RecordStorageMedium",type:"string",allowed:["NOT_IMPLEMENTED"]), Variable(name:"PossiblePlaybackStorageMedia",type:"string"), Variable(name:"PossibleRecordStorageMedia",type:"string"), Variable(name:"PossibleRecordQualityModes",type:"string"), Variable(name:"RecordMediumWriteStatus",type:"string",allowed:["NOT_IMPLEMENTED"]), Variable(name:"TransportState",type:"string",allowed:["STOPPED","PLAYING","TRANSITIONING","PAUSED_PLAYBACK","NO_MEDIA_PRESENT"]), Variable(name:"TransportStatus",type:"string",allowed:["OK","ERROR_OCCURRED"]), Variable(name:"TransportPlaySpeed",type:"string",allowed:["1"]), Variable(name:"CurrentTrack",type:"ui4"), Variable(name:"CurrentTrackDuration",type:"string"), Variable(name:"CurrentTrackMetaData",type:"string"), Variable(name:"CurrentTrackURI",type:"uri"), Variable(name:"RelativeTimePosition",type:"string"), Variable(name:"AbsoluteTimePosition",type:"string"), Variable(name:"RelativeCounterPosition",type:"i4"), Variable(name:"AbsoluteCounterPosition",type:"i4"), Variable(name:"CurrentPlayMode",type:"string",allowed:["NORMAL","REPEAT_ONE","REPEAT_ALL"]), Variable(name:"CurrentRecordQualityMode",type:"string",allowed:["NOT_IMPLEMENTED"]), Variable(name:"A_ARG_TYPE_SeekMode",type:"string",allowed:["REL_TIME"]), Variable(name:"A_ARG_TYPE_SeekTarget",type:"string")]
            actions = [Action("SetAVTransportURI",instance + [("CurrentURI","AVTransportURI"),("CurrentURIMetaData","AVTransportURIMetaData")]), Action("GetMediaInfo",instance,[("NrTracks","NumberOfTracks"),("MediaDuration","CurrentMediaDuration"),("CurrentURI","AVTransportURI"),("CurrentURIMetaData","AVTransportURIMetaData"),("NextURI","NextAVTransportURI"),("NextURIMetaData","NextAVTransportURIMetaData"),("PlayMedium","PlaybackStorageMedium"),("RecordMedium","RecordStorageMedium"),("WriteStatus","RecordMediumWriteStatus")]), Action("GetTransportInfo",instance,[("CurrentTransportState","TransportState"),("CurrentTransportStatus","TransportStatus"),("CurrentSpeed","TransportPlaySpeed")]), Action("GetPositionInfo",instance,[("Track","CurrentTrack"),("TrackDuration","CurrentTrackDuration"),("TrackMetaData","CurrentTrackMetaData"),("TrackURI","CurrentTrackURI"),("RelTime","RelativeTimePosition"),("AbsTime","AbsoluteTimePosition"),("RelCount","RelativeCounterPosition"),("AbsCount","AbsoluteCounterPosition")]), Action("GetDeviceCapabilities",instance,[("PlayMedia","PossiblePlaybackStorageMedia"),("RecMedia","PossibleRecordStorageMedia"),("RecQualityModes","PossibleRecordQualityModes")]), Action("GetTransportSettings",instance,[("PlayMode","CurrentPlayMode"),("RecQualityMode","CurrentRecordQualityMode")]), Action("Stop",instance), Action("Play",instance + [("Speed","TransportPlaySpeed")]), Action("Pause",instance), Action("Seek",instance + [("Unit","A_ARG_TYPE_SeekMode"),("Target","A_ARG_TYPE_SeekTarget")]), Action("Next",instance), Action("Previous",instance), Action("SetPlayMode",instance + [("NewPlayMode","CurrentPlayMode")])]
        default: return nil
        }
        let actionXML = actions.map { action -> String in
            let arguments = [("in",action.inputs),("out",action.outputs)].flatMap { direction, pairs in
                pairs.map { "<argument><name>\($0.0)</name><direction>\(direction)</direction><relatedStateVariable>\($0.1)</relatedStateVariable></argument>" }
            }.joined()
            return "<action><name>\(action.name)</name><argumentList>\(arguments)</argumentList></action>"
        }.joined()
        let variableXML = variables.map { variable -> String in
            let allowed = variable.allowed.isEmpty ? "" : "<allowedValueList>" + variable.allowed.map { "<allowedValue>\($0)</allowedValue>" }.joined() + "</allowedValueList>"
            let range = variable.range.map { "<allowedValueRange><minimum>\($0.0)</minimum><maximum>\($0.1)</maximum><step>1</step></allowedValueRange>" } ?? ""
            return "<stateVariable sendEvents=\"\(variable.evented ? "yes" : "no")\"><name>\(variable.name)</name><dataType>\(variable.type)</dataType>\(allowed)\(range)</stateVariable>"
        }.joined()
        return Data("<?xml version=\"1.0\" encoding=\"utf-8\"?><scpd xmlns=\"urn:schemas-upnp-org:service-1-0\"><specVersion><major>1</major><minor>0</minor></specVersion><actionList>\(actionXML)</actionList><serviceStateTable>\(variableXML)</serviceStateTable></scpd>".utf8)
    }
}
