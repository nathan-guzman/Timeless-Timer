const keyPair = await crypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify']
);

const publicKeyBuffer = await crypto.subtle.exportKey('raw', keyPair.publicKey);
const jwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);

function bufferToBase64url(buffer) {
  return Buffer.from(buffer)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

console.log('VAPID_PUBLIC_KEY=' + bufferToBase64url(publicKeyBuffer));
console.log('VAPID_PRIVATE_KEY=' + jwk.d);
