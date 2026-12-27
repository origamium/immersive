import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// Signing is otherwise lost on every regeneration; DEVELOPMENT_TEAM=XXXXXXXXXX pnpm native:tv keeps it.
const team = process.env.DEVELOPMENT_TEAM ? ` DEVELOPMENT_TEAM = ${process.env.DEVELOPMENT_TEAM};` : '';
// Optional: without it the Apple TV plays height channels only as part of a 7.1 mix.
const carrier = existsSync(fileURLToPath(new URL('./AppleTV/silent-atmos.mp4', import.meta.url)));
// The app only uses what AVKit adds to UIWindow. The linker sees no use in that and leaves the framework out, and the call crashes.
const linked = ' OTHER_LDFLAGS = ("-framework", AVKit);';
const root = fileURLToPath(new URL('./AppleTV/AcousticTV.xcodeproj/', import.meta.url));
mkdirSync(root, { recursive: true });
writeFileSync(`${root}/project.pbxproj`, `// !$*UTF8*$!
{archiveVersion = 1; classes = {}; objectVersion = 56; objects = {
A00000000000000000000001 = {isa = PBXProject; attributes = {LastUpgradeCheck = 2600;}; buildConfigurationList = A00000000000000000000002; compatibilityVersion = "Xcode 14.0"; developmentRegion = en; knownRegions = (en, ja, Base); mainGroup = A00000000000000000000003; packageReferences = (A00000000000000000000020); productRefGroup = A00000000000000000000004; projectDirPath = ""; projectRoot = ""; targets = (A00000000000000000000005);};
A00000000000000000000002 = {isa = XCConfigurationList; buildConfigurations = (A00000000000000000000010,A00000000000000000000011); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release;};
A00000000000000000000003 = {isa = PBXGroup; children = (A00000000000000000000006,A00000000000000000000018,${carrier ? 'A00000000000000000000025,' : ''}A00000000000000000000007,A00000000000000000000004); sourceTree = "<group>";};
A00000000000000000000004 = {isa = PBXGroup; children = (A00000000000000000000008); name = Products; sourceTree = "<group>";};
A00000000000000000000005 = {isa = PBXNativeTarget; buildConfigurationList = A00000000000000000000012; buildPhases = (A00000000000000000000015,A00000000000000000000016,A00000000000000000000017); buildRules = (); dependencies = (); name = AcousticTV; packageProductDependencies = (A00000000000000000000021,A00000000000000000000023); productName = AcousticTV; productReference = A00000000000000000000008; productType = "com.apple.product-type.application";};
A00000000000000000000006 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AcousticTVApp.swift; sourceTree = "<group>";};
A00000000000000000000018 = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = DisplayPatterns.swift; sourceTree = "<group>";};
A00000000000000000000019 = {isa = PBXBuildFile; fileRef = A00000000000000000000018;};
A00000000000000000000007 = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>";};
A00000000000000000000008 = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = AcousticTV.app; sourceTree = BUILT_PRODUCTS_DIR;};
A00000000000000000000009 = {isa = PBXBuildFile; fileRef = A00000000000000000000006;};
A00000000000000000000010 = {isa = XCBuildConfiguration; buildSettings = {CLANG_ENABLE_MODULES = YES; SDKROOT = appletvos; SWIFT_VERSION = 5.0; TVOS_DEPLOYMENT_TARGET = 27.0;}; name = Debug;};
A00000000000000000000011 = {isa = XCBuildConfiguration; buildSettings = {CLANG_ENABLE_MODULES = YES; SDKROOT = appletvos; SWIFT_VERSION = 5.0; TVOS_DEPLOYMENT_TARGET = 27.0;}; name = Release;};
A00000000000000000000012 = {isa = XCConfigurationList; buildConfigurations = (A00000000000000000000013,A00000000000000000000014); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release;};
A00000000000000000000013 = {isa = XCBuildConfiguration; buildSettings = {CODE_SIGN_STYLE = Automatic;${team} GENERATE_INFOPLIST_FILE = NO; INFOPLIST_FILE = Info.plist;${linked} PRODUCT_BUNDLE_IDENTIFIER = app.immersive.acoustic.tv; PRODUCT_NAME = "$(TARGET_NAME)"; SUPPORTED_PLATFORMS = "appletvos appletvsimulator"; SWIFT_OPTIMIZATION_LEVEL = "-Onone"; TARGETED_DEVICE_FAMILY = 3;}; name = Debug;};
A00000000000000000000014 = {isa = XCBuildConfiguration; buildSettings = {CODE_SIGN_STYLE = Automatic;${team} GENERATE_INFOPLIST_FILE = NO; INFOPLIST_FILE = Info.plist;${linked} PRODUCT_BUNDLE_IDENTIFIER = app.immersive.acoustic.tv; PRODUCT_NAME = "$(TARGET_NAME)"; SUPPORTED_PLATFORMS = "appletvos appletvsimulator"; TARGETED_DEVICE_FAMILY = 3;}; name = Release;};
A00000000000000000000015 = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (A00000000000000000000009,A00000000000000000000019); runOnlyForDeploymentPostprocessing = 0;};
A00000000000000000000016 = {isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = (A00000000000000000000022,A00000000000000000000024); runOnlyForDeploymentPostprocessing = 0;};
A00000000000000000000017 = {isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = (${carrier ? 'A00000000000000000000026' : ''}); runOnlyForDeploymentPostprocessing = 0;};
${carrier ? `A00000000000000000000025 = {isa = PBXFileReference; lastKnownFileType = file; path = "silent-atmos.mp4"; sourceTree = "<group>";};
A00000000000000000000026 = {isa = PBXBuildFile; fileRef = A00000000000000000000025;};
` : ''}A00000000000000000000020 = {isa = XCLocalSwiftPackageReference; relativePath = ..;};
A00000000000000000000021 = {isa = XCSwiftPackageProductDependency; package = A00000000000000000000020; productName = AcousticTransport;};
A00000000000000000000022 = {isa = PBXBuildFile; productRef = A00000000000000000000021;};
A00000000000000000000023 = {isa = XCSwiftPackageProductDependency; package = A00000000000000000000020; productName = DisplayCore;};
A00000000000000000000024 = {isa = PBXBuildFile; productRef = A00000000000000000000023;};
}; rootObject = A00000000000000000000001;}
`);
console.log('Generated native/AppleTV/AcousticTV.xcodeproj');
