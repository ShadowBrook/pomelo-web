import { useEffect } from 'react';
import { useFriendStore } from '@/stores/useFriendStore';
import { useAuthStore } from '@/stores/useAuthStore';

import { AvatarImg } from '@/components/CachedImg';
interface Props {
  onChatWithFriend: (peerId: string, nickname: string, avatar: string) => void;
}

export function FriendsPanel({ onChatWithFriend }: Props) {
  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);
  const { friends, pendingRequests, loadFriends, loadPendingRequests, acceptFriendRequest } = useFriendStore();

  useEffect(() => {
    if (token) {
      loadFriends(token);
      loadPendingRequests(token);
    }
  }, [token, loadFriends, loadPendingRequests]);

  const handleAccept = async (friendId: string) => {
    if (!user) return;
    const result = await acceptFriendRequest(user.userId, friendId);
    if (result.success) {
      // 重新加载好友列表
      if (token) loadFriends(token);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto">
      {/* 待处理申请 */}
      {pendingRequests.length > 0 && (
        <div className="border-b">
          <div className="px-3 py-2 text-xs text-text-sub bg-bg-page">好友申请</div>
          {pendingRequests.map((req) => (
            <div key={req.userId} className="flex items-center px-3 py-2 hover:bg-bg-page">
              <div className="w-9 h-9 rounded-md bg-primary/15 text-primary flex items-center justify-center text-xs overflow-hidden">
                <AvatarImg url={req.avatar} name={req.nickname} className="w-full h-full object-cover" />
              </div>
              <div className="ml-2 flex-1 min-w-0">
                <p className="text-sm font-medium text-text-main truncate">{req.nickname}</p>
                <p className="text-xs text-text-sub">申请加你为好友</p>
              </div>
              <button
                onClick={() => handleAccept(req.userId)}
                className="px-3 py-1 text-xs bg-primary text-white rounded hover:bg-primary-dark"
              >
                接受
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 好友列表 */}
      {friends.length === 0 ? (
        <p className="text-center text-sm text-text-sub py-8">暂无好友</p>
      ) : (
        friends.map((friend) => (
          <div
            key={friend.userId}
            onClick={() => onChatWithFriend(friend.userId, friend.nickname, friend.avatar)}
            className="flex items-center px-3 py-2 cursor-pointer hover:bg-bg-page"
          >
            <div className="relative">
              <div className="w-9 h-9 rounded-md bg-primary/15 text-primary flex items-center justify-center text-xs overflow-hidden">
                <AvatarImg url={friend.avatar} name={friend.nickname} className="w-full h-full object-cover" />
              </div>
              {friend.online && (
                <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-ok rounded-full border border-white"></div>
              )}
            </div>
            <div className="ml-2 flex-1 min-w-0">
              <p className="text-sm font-medium text-text-main truncate">{friend.nickname}</p>
              <p className="text-xs text-text-sub">{friend.online ? '在线' : '离线'}</p>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
