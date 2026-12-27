-- Device-bound channel key exchange and authenticated encrypted media tickets.
-- Apply to app databases through the approved migration process.
BEGIN;
CREATE TABLE IF NOT EXISTS public.chat_encryption_devices (
  id serial PRIMARY KEY, user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  device_id varchar(64) NOT NULL, public_key text NOT NULL, signing_public_key text NOT NULL, identity_signature text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_crypto_user_device ON public.chat_encryption_devices(user_id,device_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_crypto_device_id ON public.chat_encryption_devices(device_id);
CREATE INDEX IF NOT EXISTS idx_chat_crypto_user ON public.chat_encryption_devices(user_id);
CREATE TABLE IF NOT EXISTS public.chat_channel_key_versions (
  id serial PRIMARY KEY, channel_type varchar(16) NOT NULL CHECK(channel_type IN ('community','group')),
  channel_id varchar(64) NOT NULL, epoch integer NOT NULL CHECK(epoch>0),
  created_by_device_id integer NOT NULL REFERENCES public.chat_encryption_devices(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(channel_type,channel_id,epoch)
);
CREATE INDEX IF NOT EXISTS idx_chat_channel_key_lookup ON public.chat_channel_key_versions(channel_type,channel_id,epoch);
CREATE TABLE IF NOT EXISTS public.chat_channel_key_envelopes (
  id serial PRIMARY KEY, key_version_id integer NOT NULL REFERENCES public.chat_channel_key_versions(id) ON DELETE CASCADE,
  recipient_device_id integer NOT NULL REFERENCES public.chat_encryption_devices(id) ON DELETE CASCADE,
  sender_device_id integer NOT NULL REFERENCES public.chat_encryption_devices(id) ON DELETE RESTRICT,
  nonce text NOT NULL, ciphertext text NOT NULL, signature text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(key_version_id,recipient_device_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_key_envelope_recipient ON public.chat_channel_key_envelopes(recipient_device_id,key_version_id);
CREATE TABLE IF NOT EXISTS public.chat_media_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), uploader_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  channel_type varchar(16) NOT NULL CHECK(channel_type IN ('community','group')), channel_id varchar(64) NOT NULL,
  key_epoch integer NOT NULL CHECK(key_epoch>0), public_id text NOT NULL UNIQUE,
  cloudinary_asset_id text, cloudinary_version varchar(32), original_file_name varchar(255) NOT NULL,
  mime_type varchar(120) NOT NULL, file_size integer NOT NULL CHECK(file_size>0 AND file_size<=20971560),
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','uploaded','attached')),
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  uploaded_at timestamptz, attached_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_chat_media_channel ON public.chat_media_uploads(channel_type,channel_id,status);
CREATE INDEX IF NOT EXISTS idx_chat_media_uploader ON public.chat_media_uploads(uploader_id);
CREATE INDEX IF NOT EXISTS idx_chat_media_expiry ON public.chat_media_uploads(expires_at) WHERE status='pending';
ALTER TABLE public.chat_encryption_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_channel_key_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_channel_key_envelopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_media_uploads ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.chat_encryption_devices,public.chat_channel_key_versions,public.chat_channel_key_envelopes,public.chat_media_uploads FROM anon,authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON public.chat_encryption_devices,public.chat_channel_key_versions,public.chat_channel_key_envelopes,public.chat_media_uploads TO service_role;
    GRANT USAGE,SELECT ON SEQUENCE public.chat_encryption_devices_id_seq,public.chat_channel_key_versions_id_seq,public.chat_channel_key_envelopes_id_seq TO service_role;
  END IF;
END $$;
COMMIT;
