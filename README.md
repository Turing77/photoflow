# Photo Flow

Photo Flow is a cross-platform Expo / React Native app for reviewing local photos as a swipeable stream. It is designed for fast album cleanup with a Tinder-like interaction model.

## Current features

- Read local photos from the device media library
- Show photos in randomized 20-image batches from the full library
- Swipe left to keep
- Swipe right to mark for deletion
- Swipe down to favorite
- Undo the last action
- Review pending deletions in a thumbnail grid before final delete
- Open a large preview for any pending-delete image and remove it from the delete list
- Pinch to zoom and drag when zoomed in

## Tech stack

- Expo SDK 54
- React Native 0.81
- TypeScript
- Native Android project generated with Expo prebuild
- iOS builds configured for EAS cloud builds

## Project structure

- `App.tsx`: main app logic, gestures, zoom, delete review modal, random batching
- `android/`: generated native Android project for local builds and APK packaging
- `app.json`: Expo app configuration
- `eas.json`: EAS build profiles for iOS simulator, internal preview, and production builds

## Environment

The project has been developed and tested in this environment:

- Windows
- Node.js 22 LTS recommended
- JDK 17
- Android Studio
- Android SDK / Platform Tools
- USB debugging enabled on the Android device

Recommended environment variables:

```powershell
JAVA_HOME=D:\jdk17
ANDROID_HOME=C:\Users\<YourUser>\AppData\Local\Android\Sdk
Path += %JAVA_HOME%\bin
Path += %ANDROID_HOME%\platform-tools
```

## Install dependencies

```bash
npm install
```

## Run in development

For local dev client usage:

```bash
npx expo start --dev-client
```

## Build Android development app

```bash
npx expo run:android --device
```

This installs a development build to a connected Android phone.

## Build Android release APK

From the `android` directory:

```bash
gradlew.bat assembleRelease
```

Output APK:

```text
android/app/build/outputs/apk/release/app-release.apk
```

## Build iOS

iOS compilation requires Apple's toolchain. On Windows, use EAS cloud builds. On macOS, you can also generate and run the native iOS project locally.

Before the first EAS build:

```bash
npx eas-cli login
npx eas-cli build:configure
```

Build an iOS simulator app:

```bash
npm run build:ios:simulator
```

Build an internal iPhone install:

```bash
npm run build:ios:preview
```

Build a production App Store/TestFlight artifact:

```bash
npm run build:ios:production
```

On macOS, generate the native iOS project and run locally:

```bash
npm run ios:prebuild
npm run ios
```

## Install APK with adb

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

## Notes

- iPhone support requires either a Mac with Xcode or EAS / TestFlight workflow.
- Deletion uses the system media library delete API. It is a real delete request, not just an in-app hide action.
- On iOS, fully intercepting app exit is not reliable, so delete confirmation should be treated as best effort.

## Next optimization directions

- Replace `Image` with `expo-image`
- Move gestures and animations to `react-native-gesture-handler` + `react-native-reanimated`
- Split `App.tsx` into smaller modules
