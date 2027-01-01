type UploadedChatMedia = {
  channelType: string;
  channelId: string;
  keyEpoch: number;
  uploadedAt: Date | null;
  status: string;
  uploaderId: string;
  expiresAt: Date;
};

/**
 * A ticket's expiry limits how long the client may complete its Cloudinary
 * upload. Once the upload has been verified and marked "uploaded", the
 * original sender may still attach it to a queued message. This keeps
 * completed offline uploads recoverable without weakening channel, epoch,
 * membership, or uploader checks performed by the route.
 */
export function canAttachUploadedChatMedia(
  media: UploadedChatMedia | undefined,
  channelType: string,
  channelId: string,
  userId: string,
  epoch: number,
): boolean {
  return Boolean(
    media &&
      media.channelType === channelType &&
      media.channelId === channelId &&
      media.keyEpoch === epoch &&
      media.uploadedAt &&
      media.status === "uploaded" &&
      media.uploaderId === userId,
  );
}
