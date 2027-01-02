const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Neon Realtime exposes its React Native-safe client through package exports.
// Metro 0.81 disables package-exports resolution by default, which otherwise
// treats "@neon/realtime/client" as a missing physical folder.
config.resolver.unstable_enablePackageExports = true;

module.exports = config;
