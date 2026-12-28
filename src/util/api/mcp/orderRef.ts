import sha256 from './hash';

// Cart and payment ids can unlock buyer data, so agents only ever see this hash of them.
// eslint-disable-next-line import/prefer-default-export
export function getOrderRef(paymentId: string): string {
  return sha256(paymentId).slice(0, 16);
}
