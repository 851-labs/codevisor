#include <stddef.h>
#include <stdint.h>

enum { KEY_BYTES = 32, NONCE_BYTES = 12, TAG_BYTES = 16 };

#ifdef __APPLE__
#include <CommonCrypto/CommonCryptor.h>

extern CCCryptorStatus CCCryptorGCMOneshotEncrypt(CCAlgorithm alg, const void *key, size_t keyLength,
                                                  const void *iv, size_t ivLength, const void *aData,
                                                  size_t aDataLength, const void *dataIn,
                                                  size_t dataInLength, void *cipherOut, void *tagOut,
                                                  size_t tagLength);
extern CCCryptorStatus CCCryptorGCMOneshotDecrypt(CCAlgorithm alg, const void *key, size_t keyLength,
                                                  const void *iv, size_t ivLength, const void *aData,
                                                  size_t aDataLength, const void *dataIn,
                                                  size_t dataInLength, void *dataOut, const void *tagIn,
                                                  size_t tagLength);

static int32_t sealed(const uint8_t *key, const uint8_t *nonce, const uint8_t *about, size_t about_length,
                      const uint8_t *text, size_t length, uint8_t *out, uint8_t *tag) {
  return CCCryptorGCMOneshotEncrypt(kCCAlgorithmAES, key, KEY_BYTES, nonce, NONCE_BYTES, about,
                                    about_length, text, length, out, tag, TAG_BYTES) == kCCSuccess;
}

static int32_t opened(const uint8_t *key, const uint8_t *nonce, const uint8_t *about, size_t about_length,
                      const uint8_t *text, size_t length, uint8_t *out, const uint8_t *tag) {
  return CCCryptorGCMOneshotDecrypt(kCCAlgorithmAES, key, KEY_BYTES, nonce, NONCE_BYTES, about,
                                    about_length, text, length, out, tag, TAG_BYTES) == kCCSuccess;
}

#else
#include <limits.h>
#include <openssl/evp.h>

static int32_t sealed(const uint8_t *key, const uint8_t *nonce, const uint8_t *about, size_t about_length,
                      const uint8_t *text, size_t length, uint8_t *out, uint8_t *tag) {
  EVP_CIPHER_CTX *context = EVP_CIPHER_CTX_new();
  int written = 0;
  int32_t is_done = context != NULL && length <= INT_MAX && about_length <= INT_MAX &&
                    EVP_EncryptInit_ex(context, EVP_aes_256_gcm(), NULL, key, nonce) == 1 &&
                    EVP_EncryptUpdate(context, NULL, &written, about, (int)about_length) == 1 &&
                    EVP_EncryptUpdate(context, out, &written, text, (int)length) == 1 &&
                    EVP_EncryptFinal_ex(context, out + written, &written) == 1 &&
                    EVP_CIPHER_CTX_ctrl(context, EVP_CTRL_GCM_GET_TAG, TAG_BYTES, tag) == 1;
  EVP_CIPHER_CTX_free(context);
  return is_done;
}

static int32_t opened(const uint8_t *key, const uint8_t *nonce, const uint8_t *about, size_t about_length,
                      const uint8_t *text, size_t length, uint8_t *out, const uint8_t *tag) {
  EVP_CIPHER_CTX *context = EVP_CIPHER_CTX_new();
  int written = 0;
  int32_t is_done = context != NULL && length <= INT_MAX && about_length <= INT_MAX &&
                    EVP_DecryptInit_ex(context, EVP_aes_256_gcm(), NULL, key, nonce) == 1 &&
                    EVP_DecryptUpdate(context, NULL, &written, about, (int)about_length) == 1 &&
                    EVP_DecryptUpdate(context, out, &written, text, (int)length) == 1 &&
                    EVP_CIPHER_CTX_ctrl(context, EVP_CTRL_GCM_SET_TAG, TAG_BYTES, (void *)tag) == 1 &&
                    EVP_DecryptFinal_ex(context, out + written, &written) == 1;
  EVP_CIPHER_CTX_free(context);
  return is_done;
}
#endif

int32_t codevisor_seal_close(const uint8_t *key, size_t key_length, const uint8_t *nonce, size_t nonce_length,
                             const uint8_t *about, size_t about_length, const uint8_t *text, size_t length,
                             uint8_t *out, size_t out_length,
                             uint8_t *tag, size_t tag_length) {
  if (key_length != KEY_BYTES || nonce_length != NONCE_BYTES || tag_length != TAG_BYTES || out_length < length) return 0;
  return sealed(key, nonce, about, about_length, text, length, out, tag);
}

int32_t codevisor_seal_open(const uint8_t *key, size_t key_length, const uint8_t *nonce, size_t nonce_length,
                            const uint8_t *about, size_t about_length, const uint8_t *text, size_t length,
                             uint8_t *out, size_t out_length,
                            const uint8_t *tag, size_t tag_length) {
  if (key_length != KEY_BYTES || nonce_length != NONCE_BYTES || tag_length != TAG_BYTES || out_length < length) return 0;
  return opened(key, nonce, about, about_length, text, length, out, tag);
}
