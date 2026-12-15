import * as runtime from '../runtime.js';
import { ChannelUnreadAtFromJSON, } from '../models/ChannelUnreadAt.js';
import { CreatePostRequestToJSON, } from '../models/CreatePostRequest.js';
import { DoPostAction200ResponseFromJSON, } from '../models/DoPostAction200Response.js';
import { DoPostActionRequestToJSON, } from '../models/DoPostActionRequest.js';
import { FileInfoFromJSON, } from '../models/FileInfo.js';
import { PatchPostRequestToJSON, } from '../models/PatchPostRequest.js';
import { PostFromJSON, } from '../models/Post.js';
import { PostAcknowledgementFromJSON, } from '../models/PostAcknowledgement.js';
import { PostInfoFromJSON, } from '../models/PostInfo.js';
import { PostListFromJSON, } from '../models/PostList.js';
import { PostListWithSearchMatchesFromJSON, } from '../models/PostListWithSearchMatches.js';
import { SearchPostsInAllTeamsRequestToJSON, } from '../models/SearchPostsInAllTeamsRequest.js';
import { SearchPostsRequestToJSON, } from '../models/SearchPostsRequest.js';
import { SetPostReminderRequestToJSON, } from '../models/SetPostReminderRequest.js';
import { SetPostUnreadRequestToJSON, } from '../models/SetPostUnreadRequest.js';
import { StatusOKFromJSON, } from '../models/StatusOK.js';
export class PostsApi extends runtime.BaseAPI {
    async createPostRequestOpts(requestParameters) {
        if (requestParameters['createPostRequest'] == null) {
            throw new runtime.RequiredError('createPostRequest', 'Required parameter "createPostRequest" was null or undefined when calling createPost().');
        }
        const queryParameters = {};
        if (requestParameters['setOnline'] != null) {
            queryParameters['set_online'] = requestParameters['setOnline'];
        }
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts`;
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: CreatePostRequestToJSON(requestParameters['createPostRequest']),
        };
    }
    async createPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.createPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostFromJSON(jsonValue));
    }
    async createPost(requestParameters, initOverrides) {
        const response = await this.createPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async deleteAcknowledgementForPostRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling deleteAcknowledgementForPost().');
        }
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling deleteAcknowledgementForPost().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/posts/{post_id}/ack`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'DELETE',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async deleteAcknowledgementForPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.deleteAcknowledgementForPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async deleteAcknowledgementForPost(requestParameters, initOverrides) {
        const response = await this.deleteAcknowledgementForPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async deletePostRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling deletePost().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'DELETE',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async deletePostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.deletePostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async deletePost(requestParameters, initOverrides) {
        const response = await this.deletePostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async doPostActionRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling doPostAction().');
        }
        if (requestParameters['actionId'] == null) {
            throw new runtime.RequiredError('actionId', 'Required parameter "actionId" was null or undefined when calling doPostAction().');
        }
        if (requestParameters['doPostActionRequest'] == null) {
            throw new runtime.RequiredError('doPostActionRequest', 'Required parameter "doPostActionRequest" was null or undefined when calling doPostAction().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}/actions/{action_id}`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        urlPath = urlPath.replace('{action_id}', encodeURIComponent(String(requestParameters['actionId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: DoPostActionRequestToJSON(requestParameters['doPostActionRequest']),
        };
    }
    async doPostActionRaw(requestParameters, initOverrides) {
        const requestOptions = await this.doPostActionRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => DoPostAction200ResponseFromJSON(jsonValue));
    }
    async doPostAction(requestParameters, initOverrides) {
        const response = await this.doPostActionRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getEditHistoryForPostRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling getEditHistoryForPost().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}/edit_history`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getEditHistoryForPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getEditHistoryForPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(PostFromJSON));
    }
    async getEditHistoryForPost(requestParameters, initOverrides) {
        const response = await this.getEditHistoryForPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getFileInfosForPostRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling getFileInfosForPost().');
        }
        const queryParameters = {};
        if (requestParameters['includeDeleted'] != null) {
            queryParameters['include_deleted'] = requestParameters['includeDeleted'];
        }
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}/files/info`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getFileInfosForPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getFileInfosForPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue === null ? null : jsonValue.map(FileInfoFromJSON));
    }
    async getFileInfosForPost(requestParameters, initOverrides) {
        const response = await this.getFileInfosForPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getFlaggedPostsForUserRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling getFlaggedPostsForUser().');
        }
        const queryParameters = {};
        if (requestParameters['teamId'] != null) {
            queryParameters['team_id'] = requestParameters['teamId'];
        }
        if (requestParameters['channelId'] != null) {
            queryParameters['channel_id'] = requestParameters['channelId'];
        }
        if (requestParameters['page'] != null) {
            queryParameters['page'] = requestParameters['page'];
        }
        if (requestParameters['perPage'] != null) {
            queryParameters['per_page'] = requestParameters['perPage'];
        }
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/posts/flagged`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getFlaggedPostsForUserRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getFlaggedPostsForUserRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostListFromJSON(jsonValue));
    }
    async getFlaggedPostsForUser(requestParameters, initOverrides) {
        const response = await this.getFlaggedPostsForUserRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getPostRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling getPost().');
        }
        const queryParameters = {};
        if (requestParameters['includeDeleted'] != null) {
            queryParameters['include_deleted'] = requestParameters['includeDeleted'];
        }
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostFromJSON(jsonValue));
    }
    async getPost(requestParameters, initOverrides) {
        const response = await this.getPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getPostInfoRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling getPostInfo().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}/info`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getPostInfoRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getPostInfoRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostInfoFromJSON(jsonValue));
    }
    async getPostInfo(requestParameters, initOverrides) {
        const response = await this.getPostInfoRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getPostThreadRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling getPostThread().');
        }
        const queryParameters = {};
        if (requestParameters['perPage'] != null) {
            queryParameters['perPage'] = requestParameters['perPage'];
        }
        if (requestParameters['fromPost'] != null) {
            queryParameters['fromPost'] = requestParameters['fromPost'];
        }
        if (requestParameters['fromCreateAt'] != null) {
            queryParameters['fromCreateAt'] = requestParameters['fromCreateAt'];
        }
        if (requestParameters['fromUpdateAt'] != null) {
            queryParameters['fromUpdateAt'] = requestParameters['fromUpdateAt'];
        }
        if (requestParameters['direction'] != null) {
            queryParameters['direction'] = requestParameters['direction'];
        }
        if (requestParameters['skipFetchThreads'] != null) {
            queryParameters['skipFetchThreads'] = requestParameters['skipFetchThreads'];
        }
        if (requestParameters['collapsedThreads'] != null) {
            queryParameters['collapsedThreads'] = requestParameters['collapsedThreads'];
        }
        if (requestParameters['collapsedThreadsExtended'] != null) {
            queryParameters['collapsedThreadsExtended'] = requestParameters['collapsedThreadsExtended'];
        }
        if (requestParameters['updatesOnly'] != null) {
            queryParameters['updatesOnly'] = requestParameters['updatesOnly'];
        }
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}/thread`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getPostThreadRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getPostThreadRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostListFromJSON(jsonValue));
    }
    async getPostThread(requestParameters, initOverrides) {
        const response = await this.getPostThreadRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getPostsAroundLastUnreadRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling getPostsAroundLastUnread().');
        }
        if (requestParameters['channelId'] == null) {
            throw new runtime.RequiredError('channelId', 'Required parameter "channelId" was null or undefined when calling getPostsAroundLastUnread().');
        }
        const queryParameters = {};
        if (requestParameters['limitBefore'] != null) {
            queryParameters['limit_before'] = requestParameters['limitBefore'];
        }
        if (requestParameters['limitAfter'] != null) {
            queryParameters['limit_after'] = requestParameters['limitAfter'];
        }
        if (requestParameters['skipFetchThreads'] != null) {
            queryParameters['skipFetchThreads'] = requestParameters['skipFetchThreads'];
        }
        if (requestParameters['collapsedThreads'] != null) {
            queryParameters['collapsedThreads'] = requestParameters['collapsedThreads'];
        }
        if (requestParameters['collapsedThreadsExtended'] != null) {
            queryParameters['collapsedThreadsExtended'] = requestParameters['collapsedThreadsExtended'];
        }
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/channels/{channel_id}/posts/unread`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        urlPath = urlPath.replace('{channel_id}', encodeURIComponent(String(requestParameters['channelId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getPostsAroundLastUnreadRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getPostsAroundLastUnreadRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostListFromJSON(jsonValue));
    }
    async getPostsAroundLastUnread(requestParameters, initOverrides) {
        const response = await this.getPostsAroundLastUnreadRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getPostsForChannelRequestOpts(requestParameters) {
        if (requestParameters['channelId'] == null) {
            throw new runtime.RequiredError('channelId', 'Required parameter "channelId" was null or undefined when calling getPostsForChannel().');
        }
        const queryParameters = {};
        if (requestParameters['page'] != null) {
            queryParameters['page'] = requestParameters['page'];
        }
        if (requestParameters['perPage'] != null) {
            queryParameters['per_page'] = requestParameters['perPage'];
        }
        if (requestParameters['since'] != null) {
            queryParameters['since'] = requestParameters['since'];
        }
        if (requestParameters['before'] != null) {
            queryParameters['before'] = requestParameters['before'];
        }
        if (requestParameters['after'] != null) {
            queryParameters['after'] = requestParameters['after'];
        }
        if (requestParameters['includeDeleted'] != null) {
            queryParameters['include_deleted'] = requestParameters['includeDeleted'];
        }
        if (requestParameters['skipFetchThreads'] != null) {
            queryParameters['skipFetchThreads'] = requestParameters['skipFetchThreads'];
        }
        if (requestParameters['collapsedThreads'] != null) {
            queryParameters['collapsedThreads'] = requestParameters['collapsedThreads'];
        }
        if (requestParameters['collapsedThreadsExtended'] != null) {
            queryParameters['collapsedThreadsExtended'] = requestParameters['collapsedThreadsExtended'];
        }
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/channels/{channel_id}/posts`;
        urlPath = urlPath.replace('{channel_id}', encodeURIComponent(String(requestParameters['channelId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getPostsForChannelRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getPostsForChannelRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostListFromJSON(jsonValue));
    }
    async getPostsForChannel(requestParameters, initOverrides) {
        const response = await this.getPostsForChannelRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async patchPostRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling patchPost().');
        }
        if (requestParameters['patchPostRequest'] == null) {
            throw new runtime.RequiredError('patchPostRequest', 'Required parameter "patchPostRequest" was null or undefined when calling patchPost().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}/patch`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'PUT',
            headers: headerParameters,
            query: queryParameters,
            body: PatchPostRequestToJSON(requestParameters['patchPostRequest']),
        };
    }
    async patchPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.patchPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostFromJSON(jsonValue));
    }
    async patchPost(requestParameters, initOverrides) {
        const response = await this.patchPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async pinPostRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling pinPost().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}/pin`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async pinPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.pinPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async pinPost(requestParameters, initOverrides) {
        const response = await this.pinPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async saveAcknowledgementForPostRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling saveAcknowledgementForPost().');
        }
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling saveAcknowledgementForPost().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/posts/{post_id}/ack`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async saveAcknowledgementForPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.saveAcknowledgementForPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostAcknowledgementFromJSON(jsonValue));
    }
    async saveAcknowledgementForPost(requestParameters, initOverrides) {
        const response = await this.saveAcknowledgementForPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async searchPostsRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling searchPosts().');
        }
        if (requestParameters['searchPostsRequest'] == null) {
            throw new runtime.RequiredError('searchPostsRequest', 'Required parameter "searchPostsRequest" was null or undefined when calling searchPosts().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/posts/search`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: SearchPostsRequestToJSON(requestParameters['searchPostsRequest']),
        };
    }
    async searchPostsRaw(requestParameters, initOverrides) {
        const requestOptions = await this.searchPostsRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostListWithSearchMatchesFromJSON(jsonValue));
    }
    async searchPosts(requestParameters, initOverrides) {
        const response = await this.searchPostsRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async searchPostsInAllTeamsRequestOpts(requestParameters) {
        if (requestParameters['searchPostsInAllTeamsRequest'] == null) {
            throw new runtime.RequiredError('searchPostsInAllTeamsRequest', 'Required parameter "searchPostsInAllTeamsRequest" was null or undefined when calling searchPostsInAllTeams().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/search`;
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: SearchPostsInAllTeamsRequestToJSON(requestParameters['searchPostsInAllTeamsRequest']),
        };
    }
    async searchPostsInAllTeamsRaw(requestParameters, initOverrides) {
        const requestOptions = await this.searchPostsInAllTeamsRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => PostListWithSearchMatchesFromJSON(jsonValue));
    }
    async searchPostsInAllTeams(requestParameters, initOverrides) {
        const response = await this.searchPostsInAllTeamsRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async setPostReminderRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling setPostReminder().');
        }
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling setPostReminder().');
        }
        if (requestParameters['setPostReminderRequest'] == null) {
            throw new runtime.RequiredError('setPostReminderRequest', 'Required parameter "setPostReminderRequest" was null or undefined when calling setPostReminder().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/posts/{post_id}/reminder`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: SetPostReminderRequestToJSON(requestParameters['setPostReminderRequest']),
        };
    }
    async setPostReminderRaw(requestParameters, initOverrides) {
        const requestOptions = await this.setPostReminderRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async setPostReminder(requestParameters, initOverrides) {
        const response = await this.setPostReminderRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async setPostUnreadRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling setPostUnread().');
        }
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling setPostUnread().');
        }
        if (requestParameters['setPostUnreadRequest'] == null) {
            throw new runtime.RequiredError('setPostUnreadRequest', 'Required parameter "setPostUnreadRequest" was null or undefined when calling setPostUnread().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/posts/{post_id}/set_unread`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: SetPostUnreadRequestToJSON(requestParameters['setPostUnreadRequest']),
        };
    }
    async setPostUnreadRaw(requestParameters, initOverrides) {
        const requestOptions = await this.setPostUnreadRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => ChannelUnreadAtFromJSON(jsonValue));
    }
    async setPostUnread(requestParameters, initOverrides) {
        const response = await this.setPostUnreadRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async unpinPostRequestOpts(requestParameters) {
        if (requestParameters['postId'] == null) {
            throw new runtime.RequiredError('postId', 'Required parameter "postId" was null or undefined when calling unpinPost().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/{post_id}/unpin`;
        urlPath = urlPath.replace('{post_id}', encodeURIComponent(String(requestParameters['postId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async unpinPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.unpinPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async unpinPost(requestParameters, initOverrides) {
        const response = await this.unpinPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
}
