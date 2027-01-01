#include <windows.h>
#include <wincrypt.h>
#include <stdint.h>

static size_t dns_name(const WCHAR *name, uint8_t *out, size_t capacity) {
  size_t length = 0;
  for (; name[length]; length++) {
    WCHAR c = name[length];
    if (length == capacity) return 0;
    if (!(c >= 'a' && c <= 'z') && !(c >= 'A' && c <= 'Z') && !(c >= '0' && c <= '9') &&
        c != '-' && c != '.') return 0;
    out[length] = (uint8_t)c;
  }
  return length;
}

uint64_t codevisor_https_dns_name(const uint8_t *der, size_t length, uint8_t *out, size_t capacity) {
  if (!length || length > MAXDWORD) return 0;
  PCCERT_CONTEXT certificate = CertCreateCertificateContext(X509_ASN_ENCODING, der, (DWORD)length);
  if (!certificate) return 0;
  PCERT_INFO info = certificate->pCertInfo;
  PCERT_EXTENSION extension = CertFindExtension(szOID_SUBJECT_ALT_NAME2, info->cExtension, info->rgExtension);
  PCERT_ALT_NAME_INFO names = NULL;
  DWORD size = 0;
  size_t written = 0;
  if (extension && CryptDecodeObjectEx(X509_ASN_ENCODING, X509_ALTERNATE_NAME, extension->Value.pbData,
                                      extension->Value.cbData, CRYPT_DECODE_ALLOC_FLAG, NULL, &names, &size)) {
    for (DWORD i = 0; i < names->cAltEntry; i++) {
      PCERT_ALT_NAME_ENTRY entry = &names->rgAltEntry[i];
      if (entry->dwAltNameChoice != CERT_ALT_NAME_DNS_NAME) continue;
      written = dns_name(entry->pwszDNSName, out, capacity);
      break;
    }
    LocalFree(names);
  }
  CertFreeCertificateContext(certificate);
  return written;
}
