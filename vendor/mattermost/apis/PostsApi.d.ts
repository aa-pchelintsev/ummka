import * as runtime from '../runtime.js';
import { type ChannelUnreadAt } from '../models/ChannelUnreadAt.js';
import { type CreatePostRequest } from '../models/CreatePostRequest.js';
import { type DoPostAction200Response } from '../models/DoPostAction200Response.js';
import { type DoPostActionRequest } from '../models/DoPostActionRequest.js';
import { type FileInfo } from '../models/FileInfo.js';
import { type PatchPostRequest } from '../models/PatchPostRequest.js';
import { type Post } from '../models/Post.js';
import { type PostAcknowledgement } from '../models/PostAcknowledgement.js';
import { type PostInfo } from '../models/PostInfo.js';
import { type PostList } from '../models/PostList.js';
import { type PostListWithSearchMatches } from '../models/PostListWithSearchMatches.js';
import { type SearchPostsInAllTeamsRequest } from '../models/SearchPostsInAllTeamsRequest.js';
import { type SearchPostsRequest } from '../models/SearchPostsRequest.js';
import { type SetPostReminderRequest } from '../models/SetPostReminderRequest.js';
import { type SetPostUnreadRequest } from '../models/SetPostUnreadRequest.js';
import { type StatusOK } from '../models/StatusOK.js';
export interface CreatePostOperationRequest {
    createPostRequest: CreatePostRequest;
    setOnline?: boolean;
}
export interface DeleteAcknowledgementForPostRequest {
    userId: string;
    postId: string;
}
export interface DeletePostRequest {
    postId: string;
}
export interface DoPostActionOperationRequest {
    postId: string;
    actionId: string;
    doPostActionRequest: DoPostActionRequest;
}
export interface GetEditHistoryForPostRequest {
    postId: string;
}
export interface GetFileInfosForPostRequest {
    postId: string;
    includeDeleted?: boolean;
}
export interface GetFlaggedPostsForUserRequest {
    userId: string;
    teamId?: string;
    channelId?: string;
    page?: number;
    perPage?: number;
}
export interface GetPostRequest {
    postId: string;
    includeDeleted?: boolean;
}
export interface GetPostInfoRequest {
    postId: string;
}
export interface GetPostThreadRequest {
    postId: string;
    perPage?: number;
    fromPost?: string;
    fromCreateAt?: number;
    fromUpdateAt?: number;
    direction?: string;
    skipFetchThreads?: boolean;
    collapsedThreads?: boolean;
    collapsedThreadsExtended?: boolean;
    updatesOnly?: boolean;
}
export interface GetPostsAroundLastUnreadRequest {
    userId: string;
    channelId: string;
    limitBefore?: number;
    limitAfter?: number;
    skipFetchThreads?: boolean;
    collapsedThreads?: boolean;
    collapsedThreadsExtended?: boolean;
}
export interface GetPostsForChannelRequest {
    channelId: string;
    page?: number;
    perPage?: number;
    since?: number;
    before?: string;
    after?: string;
    includeDeleted?: boolean;
    skipFetchThreads?: boolean;
    collapsedThreads?: boolean;
    collapsedThreadsExtended?: boolean;
}
export interface PatchPostOperationRequest {
    postId: string;
    patchPostRequest: PatchPostRequest;
}
export interface PinPostRequest {
    postId: string;
}
export interface SaveAcknowledgementForPostRequest {
    userId: string;
    postId: string;
}
export interface SearchPostsOperationRequest {
    teamId: string;
    searchPostsRequest: SearchPostsRequest;
}
export interface SearchPostsInAllTeamsOperationRequest {
    searchPostsInAllTeamsRequest: SearchPostsInAllTeamsRequest;
}
export interface SetPostReminderOperationRequest {
    userId: string;
    postId: string;
    setPostReminderRequest: SetPostReminderRequest;
}
export interface SetPostUnreadOperationRequest {
    userId: string;
    postId: string;
    setPostUnreadRequest: SetPostUnreadRequest;
}
export interface UnpinPostRequest {
    postId: string;
}
export declare class PostsApi extends runtime.BaseAPI {
    createPostRequestOpts(requestParameters: CreatePostOperationRequest): Promise<runtime.RequestOpts>;
    createPostRaw(requestParameters: CreatePostOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Post>>;
    createPost(requestParameters: CreatePostOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Post>;
    deleteAcknowledgementForPostRequestOpts(requestParameters: DeleteAcknowledgementForPostRequest): Promise<runtime.RequestOpts>;
    deleteAcknowledgementForPostRaw(requestParameters: DeleteAcknowledgementForPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    deleteAcknowledgementForPost(requestParameters: DeleteAcknowledgementForPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    deletePostRequestOpts(requestParameters: DeletePostRequest): Promise<runtime.RequestOpts>;
    deletePostRaw(requestParameters: DeletePostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    deletePost(requestParameters: DeletePostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    doPostActionRequestOpts(requestParameters: DoPostActionOperationRequest): Promise<runtime.RequestOpts>;
    doPostActionRaw(requestParameters: DoPostActionOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<DoPostAction200Response>>;
    doPostAction(requestParameters: DoPostActionOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<DoPostAction200Response>;
    getEditHistoryForPostRequestOpts(requestParameters: GetEditHistoryForPostRequest): Promise<runtime.RequestOpts>;
    getEditHistoryForPostRaw(requestParameters: GetEditHistoryForPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Post>>>;
    getEditHistoryForPost(requestParameters: GetEditHistoryForPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Post>>;
    getFileInfosForPostRequestOpts(requestParameters: GetFileInfosForPostRequest): Promise<runtime.RequestOpts>;
    getFileInfosForPostRaw(requestParameters: GetFileInfosForPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<FileInfo> | null>>;
    getFileInfosForPost(requestParameters: GetFileInfosForPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<FileInfo> | null>;
    getFlaggedPostsForUserRequestOpts(requestParameters: GetFlaggedPostsForUserRequest): Promise<runtime.RequestOpts>;
    getFlaggedPostsForUserRaw(requestParameters: GetFlaggedPostsForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<PostList>>;
    getFlaggedPostsForUser(requestParameters: GetFlaggedPostsForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<PostList>;
    getPostRequestOpts(requestParameters: GetPostRequest): Promise<runtime.RequestOpts>;
    getPostRaw(requestParameters: GetPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Post>>;
    getPost(requestParameters: GetPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Post>;
    getPostInfoRequestOpts(requestParameters: GetPostInfoRequest): Promise<runtime.RequestOpts>;
    getPostInfoRaw(requestParameters: GetPostInfoRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<PostInfo>>;
    getPostInfo(requestParameters: GetPostInfoRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<PostInfo>;
    getPostThreadRequestOpts(requestParameters: GetPostThreadRequest): Promise<runtime.RequestOpts>;
    getPostThreadRaw(requestParameters: GetPostThreadRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<PostList>>;
    getPostThread(requestParameters: GetPostThreadRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<PostList>;
    getPostsAroundLastUnreadRequestOpts(requestParameters: GetPostsAroundLastUnreadRequest): Promise<runtime.RequestOpts>;
    getPostsAroundLastUnreadRaw(requestParameters: GetPostsAroundLastUnreadRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<PostList>>;
    getPostsAroundLastUnread(requestParameters: GetPostsAroundLastUnreadRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<PostList>;
    getPostsForChannelRequestOpts(requestParameters: GetPostsForChannelRequest): Promise<runtime.RequestOpts>;
    getPostsForChannelRaw(requestParameters: GetPostsForChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<PostList>>;
    getPostsForChannel(requestParameters: GetPostsForChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<PostList>;
    patchPostRequestOpts(requestParameters: PatchPostOperationRequest): Promise<runtime.RequestOpts>;
    patchPostRaw(requestParameters: PatchPostOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Post>>;
    patchPost(requestParameters: PatchPostOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Post>;
    pinPostRequestOpts(requestParameters: PinPostRequest): Promise<runtime.RequestOpts>;
    pinPostRaw(requestParameters: PinPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    pinPost(requestParameters: PinPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    saveAcknowledgementForPostRequestOpts(requestParameters: SaveAcknowledgementForPostRequest): Promise<runtime.RequestOpts>;
    saveAcknowledgementForPostRaw(requestParameters: SaveAcknowledgementForPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<PostAcknowledgement>>;
    saveAcknowledgementForPost(requestParameters: SaveAcknowledgementForPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<PostAcknowledgement>;
    searchPostsRequestOpts(requestParameters: SearchPostsOperationRequest): Promise<runtime.RequestOpts>;
    searchPostsRaw(requestParameters: SearchPostsOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<PostListWithSearchMatches>>;
    searchPosts(requestParameters: SearchPostsOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<PostListWithSearchMatches>;
    searchPostsInAllTeamsRequestOpts(requestParameters: SearchPostsInAllTeamsOperationRequest): Promise<runtime.RequestOpts>;
    searchPostsInAllTeamsRaw(requestParameters: SearchPostsInAllTeamsOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<PostListWithSearchMatches>>;
    searchPostsInAllTeams(requestParameters: SearchPostsInAllTeamsOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<PostListWithSearchMatches>;
    setPostReminderRequestOpts(requestParameters: SetPostReminderOperationRequest): Promise<runtime.RequestOpts>;
    setPostReminderRaw(requestParameters: SetPostReminderOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    setPostReminder(requestParameters: SetPostReminderOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    setPostUnreadRequestOpts(requestParameters: SetPostUnreadOperationRequest): Promise<runtime.RequestOpts>;
    setPostUnreadRaw(requestParameters: SetPostUnreadOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ChannelUnreadAt>>;
    setPostUnread(requestParameters: SetPostUnreadOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ChannelUnreadAt>;
    unpinPostRequestOpts(requestParameters: UnpinPostRequest): Promise<runtime.RequestOpts>;
    unpinPostRaw(requestParameters: UnpinPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    unpinPost(requestParameters: UnpinPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
}
