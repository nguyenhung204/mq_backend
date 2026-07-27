export const USER_SELLER_GRANTED_EVENT = 'user.seller_granted';

export interface UserSellerGrantedPayload {
  userId: string;
  shopId?: string;
}
