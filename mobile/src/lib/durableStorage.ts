/**
 * App-private durable key/value storage.
 * Existing AsyncStorage values are imported into SQLite on first read. The
 * legacy value is deleted only after the SQLite write succeeds.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getLocalKeys, getLocalValue, removeLocalValue, setLocalValue, pruneLocalValues } from './offlineStore';

export async function getDurableValue(key: string): Promise<string | null> {
  const stored = await getLocalValue(key);
  if (stored !== null) return stored;
  const legacy = await AsyncStorage.getItem(key);
  if (legacy === null) return null;
  await setLocalValue(key, legacy);
  await AsyncStorage.removeItem(key);
  return legacy;
}

export async function setDurableValue(key: string, value: string): Promise<void> {
  await setLocalValue(key, value);
  await AsyncStorage.removeItem(key).catch(() => undefined);
  if (key.startsWith('@daily_love_public_cache:')) {
    await pruneLocalValues('@daily_love_public_cache:', 500);
  } else if (key.startsWith('@daily_love_private_cache:')) {
    const userPrefix = key.split(':').slice(0, 2).join(':') + ':';
    await pruneLocalValues(userPrefix, 200);
  }
}

export async function removeDurableValue(key: string): Promise<void> {
  await removeLocalValue(key);
  await AsyncStorage.removeItem(key).catch(() => undefined);
}

export async function getDurableKeys(prefix = ''): Promise<string[]> {
  const legacyKeys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(prefix));
  for (const key of legacyKeys) {
    const value = await AsyncStorage.getItem(key);
    if (value !== null) {
      await setLocalValue(key, value);
      await AsyncStorage.removeItem(key);
    }
  }
  return getLocalKeys(prefix);
}
