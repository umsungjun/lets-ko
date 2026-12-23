export interface GuestbookMessage {
  id: string;
  nickname: string;
  message: string;
  created_at: string;
  reactions?: Record<string, number>;
}
