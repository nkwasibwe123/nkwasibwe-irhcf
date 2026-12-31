"use strict";

const express = require("express");
const crypto = require("node:crypto");
const { getCloudinaryConfigStatus, createDirectUploadSignature, getUploadedAsset, uploadBuffer, getSignedDeliveryUrl, deleteAsset } = require("../media/cloudinary-storage");

function ensureSocialSchema(pool) {
  if (!pool || typeof pool.query !== "function") throw new Error("Social routes require a database pool.");
  return pool.query(`
    CREATE TABLE IF NOT EXISTS social_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      interests JSONB NOT NULL DEFAULT '[]'::jsonb,
      dislikes JSONB NOT NULL DEFAULT '[]'::jsonb,
      wishes JSONB NOT NULL DEFAULT '[]'::jsonb,
      personal_statement TEXT NOT NULL DEFAULT '',
      education JSONB NOT NULL DEFAULT '[]'::jsonb,
      skills JSONB NOT NULL DEFAULT '[]'::jsonb,
      languages JSONB NOT NULL DEFAULT '[]'::jsonb,
      employment_history JSONB NOT NULL DEFAULT '[]'::jsonb,
      avatar_url TEXT,
      visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','friends','private')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS social_friend_requests (
      id BIGSERIAL PRIMARY KEY,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (sender_id <> recipient_id),
      UNIQUE (sender_id, recipient_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_friend_recipient_status ON social_friend_requests(recipient_id,status,created_at DESC);
    CREATE TABLE IF NOT EXISTS social_follows (
      follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      followed_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (follower_id, followed_id),
      CHECK (follower_id <> followed_id)
    );
    CREATE TABLE IF NOT EXISTS social_posts (
      id BIGSERIAL PRIMARY KEY,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL DEFAULT '',
      media JSONB NOT NULL DEFAULT '[]'::jsonb,
      visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','friends','private')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (length(body) <= 5000)
    );
    ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS shared_post_id BIGINT REFERENCES social_posts(id) ON DELETE CASCADE;
    CREATE INDEX IF NOT EXISTS idx_social_posts_shared ON social_posts(shared_post_id) WHERE shared_post_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_social_posts_unique_repost ON social_posts(author_id,shared_post_id) WHERE shared_post_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_social_posts_feed ON social_posts(created_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS idx_social_posts_author ON social_posts(author_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS social_post_comments (
      id BIGSERIAL PRIMARY KEY,
      post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_comments_post ON social_post_comments(post_id,created_at ASC);
    CREATE TABLE IF NOT EXISTS social_post_reactions (
      post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reaction TEXT NOT NULL DEFAULT 'like' CHECK (reaction IN ('like','love','laugh','wow','sad','angry')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(post_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS social_saved_posts (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(user_id,post_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_saved_posts_user ON social_saved_posts(user_id,created_at DESC,post_id DESC);
    CREATE TABLE IF NOT EXISTS social_post_polls (
      post_id BIGINT PRIMARY KEY REFERENCES social_posts(id) ON DELETE CASCADE,
      question TEXT NOT NULL CHECK(length(question) BETWEEN 1 AND 240),
      options JSONB NOT NULL CHECK(jsonb_typeof(options)='array'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS social_poll_votes (
      post_id BIGINT NOT NULL REFERENCES social_post_polls(post_id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      option_index INTEGER NOT NULL CHECK(option_index BETWEEN 0 AND 5),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(post_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_poll_votes_post ON social_poll_votes(post_id,option_index);
    CREATE TABLE IF NOT EXISTS social_events (
      id BIGSERIAL PRIMARY KEY,
      creator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
      description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=5000),
      location TEXT NOT NULL DEFAULT '' CHECK(length(location)<=200),
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','friends','private')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK(ends_at>starts_at)
    );
    CREATE INDEX IF NOT EXISTS idx_social_events_calendar ON social_events(starts_at,id);
    CREATE INDEX IF NOT EXISTS idx_social_events_creator ON social_events(creator_id,starts_at DESC);
    CREATE TABLE IF NOT EXISTS social_event_rsvps (
      event_id BIGINT NOT NULL REFERENCES social_events(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      response TEXT NOT NULL CHECK(response IN ('going','interested','not_going')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(event_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_event_rsvps_event ON social_event_rsvps(event_id,response);
    CREATE TABLE IF NOT EXISTS social_blocks (
      blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(blocker_id,blocked_id),
      CHECK (blocker_id <> blocked_id)
    );
    CREATE TABLE IF NOT EXISTS social_conversations (
      id BIGSERIAL PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      is_group BOOLEAN NOT NULL DEFAULT FALSE,
      created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS social_conversation_members (
      conversation_id BIGINT NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_read_at TIMESTAMPTZ,
      PRIMARY KEY(conversation_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_members_user ON social_conversation_members(user_id,conversation_id);
    ALTER TABLE social_conversation_members ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member';
    UPDATE social_conversation_members m SET role='owner'
      FROM social_conversations conv
      WHERE conv.id=m.conversation_id AND conv.is_group=TRUE
        AND conv.created_by=m.user_id AND m.role='member';
    CREATE TABLE IF NOT EXISTS social_chat_polls (
      id BIGSERIAL PRIMARY KEY,
      conversation_id BIGINT NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
      created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      question TEXT NOT NULL CHECK(length(question) BETWEEN 3 AND 300),
      multiple_choice BOOLEAN NOT NULL DEFAULT FALSE,
      is_closed BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_social_chat_polls_conversation ON social_chat_polls(conversation_id,id DESC);
    CREATE TABLE IF NOT EXISTS social_chat_poll_options (
      id BIGSERIAL PRIMARY KEY,
      poll_id BIGINT NOT NULL REFERENCES social_chat_polls(id) ON DELETE CASCADE,
      label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
      position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 9),
      UNIQUE(poll_id,position),
      UNIQUE(poll_id,label)
    );
    CREATE TABLE IF NOT EXISTS social_chat_poll_votes (
      poll_id BIGINT NOT NULL REFERENCES social_chat_polls(id) ON DELETE CASCADE,
      option_id BIGINT NOT NULL REFERENCES social_chat_poll_options(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(poll_id,option_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_chat_poll_votes_user ON social_chat_poll_votes(poll_id,user_id);
    CREATE TABLE IF NOT EXISTS social_group_invites (
      id BIGSERIAL PRIMARY KEY,
      conversation_id BIGINT NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      max_uses INTEGER NOT NULL DEFAULT 50 CHECK(max_uses BETWEEN 1 AND 50),
      use_count INTEGER NOT NULL DEFAULT 0 CHECK(use_count>=0),
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_group_invites_active ON social_group_invites(conversation_id,expires_at) WHERE revoked_at IS NULL;
    CREATE TABLE IF NOT EXISTS social_privacy_settings (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      profile_visibility TEXT NOT NULL DEFAULT 'public' CHECK(profile_visibility IN ('public','friends','private')),
      online_status_visibility TEXT NOT NULL DEFAULT 'friends' CHECK(online_status_visibility IN ('everyone','friends','nobody')),
      read_receipts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      story_default_audience TEXT NOT NULL DEFAULT 'friends' CHECK(story_default_audience IN ('public','friends','private')),
      allow_friend_requests TEXT NOT NULL DEFAULT 'everyone' CHECK(allow_friend_requests IN ('everyone','friends_of_friends','nobody')),
      searchable BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS social_presence (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS social_typing (
      conversation_id BIGINT NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(conversation_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_typing_expiry ON social_typing(conversation_id,updated_at);
    CREATE TABLE IF NOT EXISTS social_calls (
      id BIGSERIAL PRIMARY KEY,
      conversation_id BIGINT NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
      caller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      callee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      call_type TEXT NOT NULL CHECK(call_type IN ('audio','video')),
      status TEXT NOT NULL DEFAULT 'ringing' CHECK(status IN ('ringing','accepted','rejected','ended','expired')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW()+INTERVAL '60 seconds'),
      accepted_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ,
      CHECK(caller_id<>callee_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_social_calls_one_active_per_conversation
      ON social_calls(conversation_id) WHERE status IN ('ringing','accepted');
    CREATE INDEX IF NOT EXISTS idx_social_calls_callee_pending ON social_calls(callee_id,status,created_at DESC);
    CREATE TABLE IF NOT EXISTS social_call_signals (
      id BIGSERIAL PRIMARY KEY,
      call_id BIGINT NOT NULL REFERENCES social_calls(id) ON DELETE CASCADE,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      signal_type TEXT NOT NULL CHECK(signal_type IN ('offer','answer','ice')),
      payload JSONB NOT NULL CHECK(jsonb_typeof(payload)='object'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_call_signals_poll ON social_call_signals(call_id,id);
    CREATE TABLE IF NOT EXISTS social_channels (
      id BIGSERIAL PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 80),
      description TEXT NOT NULL DEFAULT '',
      visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','private')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS social_channel_members (
      channel_id BIGINT NOT NULL REFERENCES social_channels(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner','moderator','member')),
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(channel_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS social_channel_subscriptions (
      channel_id BIGINT NOT NULL REFERENCES social_channels(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(channel_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_channel_subscriptions_user ON social_channel_subscriptions(user_id,channel_id);
    CREATE TABLE IF NOT EXISTS social_live_sessions (
      id BIGSERIAL PRIMARY KEY,
      channel_id BIGINT NOT NULL REFERENCES social_channels(id) ON DELETE CASCADE,
      host_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL CHECK(length(title) BETWEEN 2 AND 120),
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','live','ended','cancelled')),
      scheduled_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_live_sessions_status ON social_live_sessions(status,scheduled_at,created_at DESC);
    CREATE TABLE IF NOT EXISTS social_live_session_viewers (
      session_id BIGINT NOT NULL REFERENCES social_live_sessions(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(session_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_live_viewers_presence ON social_live_session_viewers(session_id,last_seen_at);
    CREATE TABLE IF NOT EXISTS social_live_session_messages (
      id BIGSERIAL PRIMARY KEY,
      session_id BIGINT NOT NULL REFERENCES social_live_sessions(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 1000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_live_messages_session ON social_live_session_messages(session_id,id DESC);
    CREATE TABLE IF NOT EXISTS social_live_session_signals (
      id BIGSERIAL PRIMARY KEY,
      session_id BIGINT NOT NULL REFERENCES social_live_sessions(id) ON DELETE CASCADE,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      signal_type TEXT NOT NULL CHECK(signal_type IN ('offer','answer','ice','leave')),
      payload JSONB NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(payload)='object'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK(sender_id<>recipient_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_live_signals_recipient ON social_live_session_signals(session_id,recipient_id,id);


    CREATE TABLE IF NOT EXISTS social_channel_posts (
      id BIGSERIAL PRIMARY KEY,
      channel_id BIGINT NOT NULL REFERENCES social_channels(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 5000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      edited_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_social_channels_visibility ON social_channels(visibility,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_social_channel_members_user ON social_channel_members(user_id,channel_id);
    CREATE INDEX IF NOT EXISTS idx_social_channel_posts_feed ON social_channel_posts(channel_id,created_at DESC,id DESC);
    ALTER TABLE social_channel_posts ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE social_channel_posts ADD COLUMN IF NOT EXISTS pinned_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE social_channel_posts ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_social_channel_posts_pinned ON social_channel_posts(channel_id,is_pinned,pinned_at DESC,id DESC);

    CREATE TABLE IF NOT EXISTS social_channel_post_reactions (
      post_id BIGINT NOT NULL REFERENCES social_channel_posts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reaction TEXT NOT NULL CHECK(reaction IN ('like','love','laugh','wow','sad','angry')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(post_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS social_channel_post_comments (
      id BIGSERIAL PRIMARY KEY,
      post_id BIGINT NOT NULL REFERENCES social_channel_posts(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_social_channel_comments_post ON social_channel_post_comments(post_id,created_at ASC);


    CREATE TABLE IF NOT EXISTS social_companies (
      id BIGSERIAL PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 120),
      description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=3000),
      website TEXT NOT NULL DEFAULT '' CHECK(length(website)<=500),
      location TEXT NOT NULL DEFAULT '' CHECK(length(location)<=200),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_companies_owner ON social_companies(owner_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS social_jobs (
      id BIGSERIAL PRIMARY KEY,
      company_id BIGINT NOT NULL REFERENCES social_companies(id) ON DELETE CASCADE,
      created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL CHECK(length(title) BETWEEN 3 AND 160),
      description TEXT NOT NULL CHECK(length(description) BETWEEN 20 AND 10000),
      location TEXT NOT NULL DEFAULT '' CHECK(length(location)<=200),
      employment_type TEXT NOT NULL DEFAULT 'full-time' CHECK(employment_type IN ('full-time','part-time','contract','internship','temporary')),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_jobs_discovery ON social_jobs(status,created_at DESC,id DESC);
    CREATE TABLE IF NOT EXISTS social_job_applications (
      id BIGSERIAL PRIMARY KEY,
      job_id BIGINT NOT NULL REFERENCES social_jobs(id) ON DELETE CASCADE,
      applicant_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cover_note TEXT NOT NULL DEFAULT '' CHECK(length(cover_note)<=3000),
      status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','reviewing','shortlisted','rejected','accepted')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(job_id,applicant_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_job_applications_job ON social_job_applications(job_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS social_video_watch_history (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
      watched_seconds INTEGER NOT NULL DEFAULT 0 CHECK(watched_seconds>=0),
      duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK(duration_seconds>=0),
      completed BOOLEAN NOT NULL DEFAULT FALSE,
      last_watched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(user_id,post_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_video_watch_history_recent ON social_video_watch_history(user_id,last_watched_at DESC);
    CREATE TABLE IF NOT EXISTS social_video_reports (
      id BIGSERIAL PRIMARY KEY,
      post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
      reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reason TEXT NOT NULL CHECK(reason IN ('spam','harassment','hate','violence','sexual_content','misinformation','copyright','other')),
      details TEXT NOT NULL DEFAULT '' CHECK(length(details)<=1000),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','reviewing','resolved','dismissed')),
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      moderator_note TEXT NOT NULL DEFAULT '' CHECK(length(moderator_note)<=2000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(post_id,reporter_id)
    );
    ALTER TABLE social_video_reports ADD COLUMN IF NOT EXISTS reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE social_video_reports ADD COLUMN IF NOT EXISTS moderator_note TEXT NOT NULL DEFAULT '' CHECK(length(moderator_note)<=2000);
    CREATE INDEX IF NOT EXISTS idx_social_video_reports_queue ON social_video_reports(status,created_at DESC);
    CREATE TABLE IF NOT EXISTS social_video_playlists (
      id BIGSERIAL PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
      description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=500),
      visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('public','private')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_video_playlists_owner ON social_video_playlists(owner_id,updated_at DESC);
    CREATE TABLE IF NOT EXISTS social_video_playlist_items (
      playlist_id BIGINT NOT NULL REFERENCES social_video_playlists(id) ON DELETE CASCADE,
      post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
      added_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(playlist_id,post_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_video_playlist_items_order ON social_video_playlist_items(playlist_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS social_messages (
      id BIGSERIAL PRIMARY KEY,
      conversation_id BIGINT NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 5000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_messages_conversation ON social_messages(conversation_id,id DESC);
    ALTER TABLE social_messages ADD COLUMN IF NOT EXISTS client_message_id UUID;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_social_messages_sender_client_id
      ON social_messages(sender_id,client_message_id) WHERE client_message_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS social_reports (
      id BIGSERIAL PRIMARY KEY,
      reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      post_id BIGINT REFERENCES social_posts(id) ON DELETE CASCADE,
      message_id BIGINT REFERENCES social_messages(id) ON DELETE CASCADE,
      reason TEXT NOT NULL CHECK(reason IN ('spam','harassment','hate','violence','nudity','scam','impersonation','privacy','other')),
      details TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','reviewing','actioned','dismissed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK(num_nonnulls(target_user_id,post_id,message_id)=1),
      CHECK(length(details)<=2000)
    );
    CREATE INDEX IF NOT EXISTS idx_social_reports_review ON social_reports(status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_social_reports_reporter ON social_reports(reporter_id,created_at DESC);
    ALTER TABLE social_reports ADD COLUMN IF NOT EXISTS reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE social_reports ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
    ALTER TABLE social_reports ADD COLUMN IF NOT EXISTS moderator_note TEXT NOT NULL DEFAULT '' CHECK(length(moderator_note)<=2000);
    CREATE TABLE IF NOT EXISTS social_notifications (
      id BIGSERIAL PRIMARY KEY,
      recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      type TEXT NOT NULL CHECK(type IN ('friend_request','friend_accepted','message','comment','reaction','event_rsvp')),
      resource_type TEXT NOT NULL DEFAULT '',
      resource_id BIGINT,
      conversation_id BIGINT REFERENCES social_conversations(id) ON DELETE CASCADE,
      title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
      body TEXT NOT NULL DEFAULT '' CHECK(length(body)<=500),
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_social_notifications_inbox ON social_notifications(recipient_id,is_read,id DESC);
    ALTER TABLE social_notifications ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
    ALTER TABLE social_notifications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_social_notifications_active_inbox ON social_notifications(recipient_id,id DESC) WHERE deleted_at IS NULL;
    CREATE TABLE IF NOT EXISTS social_action_limits (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      action_count INTEGER NOT NULL DEFAULT 0 CHECK(action_count>=0),
      PRIMARY KEY(user_id,action)
    );
    ALTER TABLE social_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
    ALTER TABLE social_messages ADD COLUMN IF NOT EXISTS media JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE social_messages ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
    ALTER TABLE social_messages ADD COLUMN IF NOT EXISTS pinned_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE social_messages ADD COLUMN IF NOT EXISTS forwarded_from_message_id BIGINT REFERENCES social_messages(id) ON DELETE SET NULL;
    ALTER TABLE social_messages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_social_messages_expiry ON social_messages(expires_at) WHERE expires_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS social_conversation_preferences (
      conversation_id BIGINT NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      muted_until TIMESTAMPTZ,
      disappearing_seconds INTEGER NOT NULL DEFAULT 0 CHECK(disappearing_seconds IN (0,60,300,3600,86400,604800)),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(conversation_id,user_id)
    );
    ALTER TABLE social_conversation_preferences ADD COLUMN IF NOT EXISTS disappearing_seconds INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE social_messages ADD COLUMN IF NOT EXISTS reply_to_message_id BIGINT REFERENCES social_messages(id) ON DELETE SET NULL;
    CREATE TABLE IF NOT EXISTS social_message_reactions (
      message_id BIGINT NOT NULL REFERENCES social_messages(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reaction TEXT NOT NULL CHECK (reaction IN ('like','love','laugh','wow','sad','angry')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(message_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_message_reactions_message ON social_message_reactions(message_id);
    CREATE TABLE IF NOT EXISTS social_message_hidden_for (
      message_id BIGINT NOT NULL REFERENCES social_messages(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hidden_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(message_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_message_hidden_user ON social_message_hidden_for(user_id,message_id);
    CREATE TABLE IF NOT EXISTS social_message_deliveries (
      message_id BIGINT NOT NULL REFERENCES social_messages(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      delivered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(message_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_message_deliveries_user ON social_message_deliveries(user_id,message_id);

    CREATE TABLE IF NOT EXISTS social_media_uploads (
      id UUID PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK (purpose IN ('chat','voice-note','video-note','watch','story','community','profile','marketplace','document','other')),
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      expected_bytes BIGINT NOT NULL CHECK (expected_bytes > 0),
      actual_bytes BIGINT,
      resource_type TEXT NOT NULL CHECK (resource_type IN ('image','video','raw')),
      delivery_type TEXT NOT NULL DEFAULT 'authenticated' CHECK (delivery_type IN ('authenticated','private')),
      cloudinary_public_id TEXT NOT NULL UNIQUE,
      cloudinary_format TEXT,
      document_category TEXT,
      document_title TEXT,
      document_issuer TEXT NOT NULL DEFAULT '',
      document_issued_on DATE,
      document_expires_on DATE,
      document_notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      confirmed_at TIMESTAMPTZ
    );
    ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS document_category TEXT;
    ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS document_title TEXT;
    ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS document_issuer TEXT NOT NULL DEFAULT '';
    ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS document_issued_on DATE;
    ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS document_expires_on DATE;
    ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS document_notes TEXT NOT NULL DEFAULT '';
    CREATE INDEX IF NOT EXISTS idx_social_media_uploads_owner_status ON social_media_uploads(owner_id,status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_social_media_uploads_expiry ON social_media_uploads(expires_at) WHERE status='pending';

    CREATE TABLE IF NOT EXISTS social_media_assets (
      id BIGSERIAL PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_size BIGINT NOT NULL CHECK(byte_size > 0),
      content BYTEA,
      cloudinary_public_id TEXT,
      cloudinary_resource_type TEXT,
      cloudinary_format TEXT,
      secure_url TEXT,
      cloudinary_delivery_type TEXT NOT NULL DEFAULT 'authenticated',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS media_asset_id BIGINT REFERENCES social_media_assets(id) ON DELETE SET NULL;
    ALTER TABLE social_media_assets DROP CONSTRAINT IF EXISTS social_media_assets_byte_size_check;
    ALTER TABLE social_media_assets ALTER COLUMN byte_size TYPE BIGINT;
    ALTER TABLE social_media_assets ADD CONSTRAINT social_media_assets_byte_size_check CHECK (byte_size > 0);
    ALTER TABLE social_media_assets ALTER COLUMN content DROP NOT NULL;
    ALTER TABLE social_media_assets ADD COLUMN IF NOT EXISTS cloudinary_public_id TEXT;
    ALTER TABLE social_media_assets ADD COLUMN IF NOT EXISTS cloudinary_resource_type TEXT;
    ALTER TABLE social_media_assets ADD COLUMN IF NOT EXISTS cloudinary_format TEXT;
    ALTER TABLE social_media_assets ADD COLUMN IF NOT EXISTS secure_url TEXT;
    ALTER TABLE social_media_assets ADD COLUMN IF NOT EXISTS cloudinary_delivery_type TEXT NOT NULL DEFAULT 'authenticated';
    CREATE INDEX IF NOT EXISTS idx_social_media_owner_created ON social_media_assets(owner_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS social_stories (
      id BIGSERIAL PRIMARY KEY,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL DEFAULT '',
      media JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(media)='array'),
      visibility TEXT NOT NULL DEFAULT 'friends' CHECK (visibility IN ('public','friends','private')),
      expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (length(body) <= 1000),
      CHECK (length(body) > 0 OR jsonb_array_length(media) > 0)
    );
    CREATE INDEX IF NOT EXISTS idx_social_stories_expiry ON social_stories(expires_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS idx_social_stories_author ON social_stories(author_id,expires_at DESC);
    CREATE TABLE IF NOT EXISTS social_story_reactions (
      story_id BIGINT NOT NULL REFERENCES social_stories(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reaction TEXT NOT NULL CHECK(reaction IN ('like','love','laugh','wow','sad','angry')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(story_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_story_reactions_story ON social_story_reactions(story_id,reaction);
    CREATE TABLE IF NOT EXISTS social_story_views (
      story_id BIGINT NOT NULL REFERENCES social_stories(id) ON DELETE CASCADE,
      viewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(story_id,viewer_id)
    );
    CREATE INDEX IF NOT EXISTS idx_social_story_views_story_viewed ON social_story_views(story_id,viewed_at DESC);

    CREATE TABLE IF NOT EXISTS social_profile_documents (
      id BIGSERIAL PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 80),
      title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160), file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL, byte_size BIGINT NOT NULL CHECK(byte_size > 0),
      content BYTEA, cloudinary_public_id TEXT, cloudinary_resource_type TEXT,
      cloudinary_format TEXT, cloudinary_delivery_type TEXT NOT NULL DEFAULT 'authenticated',
      issuer TEXT NOT NULL DEFAULT '', issued_on DATE, expires_on DATE,
      notes TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE social_profile_documents DROP CONSTRAINT IF EXISTS social_profile_documents_byte_size_check;
    ALTER TABLE social_profile_documents ALTER COLUMN byte_size TYPE BIGINT;
    ALTER TABLE social_profile_documents ADD CONSTRAINT social_profile_documents_byte_size_check CHECK (byte_size > 0);
    ALTER TABLE social_profile_documents ALTER COLUMN content DROP NOT NULL;
    ALTER TABLE social_profile_documents ADD COLUMN IF NOT EXISTS cloudinary_public_id TEXT;
    ALTER TABLE social_profile_documents ADD COLUMN IF NOT EXISTS cloudinary_resource_type TEXT;
    ALTER TABLE social_profile_documents ADD COLUMN IF NOT EXISTS cloudinary_format TEXT;
    ALTER TABLE social_profile_documents ADD COLUMN IF NOT EXISTS cloudinary_delivery_type TEXT NOT NULL DEFAULT 'authenticated';
    CREATE INDEX IF NOT EXISTS idx_social_profile_documents_owner_created ON social_profile_documents(owner_id,created_at DESC);
    ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS profile_document_id BIGINT REFERENCES social_profile_documents(id) ON DELETE SET NULL;
    ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS interests JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS dislikes JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS wishes JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS personal_statement TEXT NOT NULL DEFAULT '';
    ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS education JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS skills JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS languages JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS employment_history JSONB NOT NULL DEFAULT '[]'::jsonb;
  `);
}

function createSocialRouter({ pool, authenticateToken } = {}) {
  if (!pool || typeof pool.query !== "function") throw new Error("Social router requires a database pool.");
  if (typeof authenticateToken !== "function") throw new Error("Social router requires authentication middleware.");
  const router = express.Router();
  router.use(authenticateToken);

  const userId = req => Number(req.user?.id);
  const validId = value => /^\d+$/.test(String(value || "")) && Number(value) > 0;
  const fail = (res, status, error) => res.status(status).json({ success: false, error });
  const mediaUploadMaxBytes = Math.max(1024 * 1024, Math.min(2 * 1024 * 1024 * 1024, Number(process.env.MEDIA_MAX_UPLOAD_BYTES) || 100 * 1024 * 1024));
  const allowedUploadPurposes = new Set(["chat","voice-note","video-note","watch","story","community","profile","marketplace","document","other"]);
  const forbiddenMimeTypes = new Set(["text/html","application/javascript","text/javascript","image/svg+xml","application/x-msdownload"]);
  router.post("/uploads/sign", async (req,res) => {
    const fileName = String(req.body?.fileName || "").split(/[\\/]/).pop().trim().slice(0,240);
    const mimeType = String(req.body?.mimeType || "application/octet-stream").toLowerCase().slice(0,120);
    const sizeBytes = Number(req.body?.sizeBytes);
    const purpose = String(req.body?.purpose || "other");
    const documentCategory=String(req.body?.category||"").trim();
    const documentTitle=String(req.body?.title||"").trim().slice(0,160);
    const documentIssuer=String(req.body?.issuer||"").trim().slice(0,160);
    const documentIssuedOn=req.body?.issuedOn?String(req.body.issuedOn):null;
    const documentExpiresOn=req.body?.expiresOn?String(req.body.expiresOn):null;
    const documentNotes=String(req.body?.notes||"").trim().slice(0,2000);
    const validDate=value=>!value||/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+"T00:00:00Z"));
    if (!fileName || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > mediaUploadMaxBytes || !allowedUploadPurposes.has(purpose) || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mimeType) || forbiddenMimeTypes.has(mimeType) ||
      (purpose==="document"&&(!profileDocumentTypes.has(documentCategory)||!documentTitle)) || !validDate(documentIssuedOn) || !validDate(documentExpiresOn)) {
      return fail(res,400,"Invalid file metadata, document details, purpose, or file size limit.");
    }
    if (!getCloudinaryConfigStatus().configured) return fail(res,503,"Cloudinary storage is not configured.");
    const resourceType = mimeType.startsWith("image/") ? "image" : (mimeType.startsWith("video/") || mimeType.startsWith("audio/")) ? "video" : "raw";
    const uploadId = crypto.randomUUID();
    const folder = `nkwasibwe-irhcf/${purpose}`;
    const publicId = uploadId;
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    try {
      const signed = createDirectUploadSignature({publicId,folder,resourceType,deliveryType:"authenticated"});
      await pool.query(
        "INSERT INTO social_media_uploads(id,owner_id,purpose,file_name,mime_type,expected_bytes,resource_type,delivery_type,cloudinary_public_id,expires_at,document_category,document_title,document_issuer,document_issued_on,document_expires_on,document_notes) VALUES($1,$2,$3,$4,$5,$6,$7,'authenticated',$8,$9,$10,$11,$12,$13,$14,$15)",
        [uploadId,userId(req),purpose,fileName,mimeType,sizeBytes,resourceType,publicId,expiresAt,purpose==="document"?documentCategory:null,purpose==="document"?documentTitle:null,documentIssuer,documentIssuedOn,documentExpiresOn,documentNotes]
      );
      return res.status(201).json({success:true,upload:{id:uploadId,signature:signed.signature,timestamp:signed.timestamp,apiKey:signed.apiKey,cloudName:signed.cloudName,uploadUrl:signed.uploadUrl,folder:signed.folder,publicId:signed.publicId,resourceType,deliveryType:signed.deliveryType,overwrite:false,expiresAt:expiresAt.toISOString(),chunkSize:6*1024*1024,chunked:sizeBytes>20*1024*1024}});
    } catch(error) {
      await pool.query("DELETE FROM social_media_uploads WHERE id=$1 AND owner_id=$2",[uploadId,userId(req)]).catch(()=>{});
      return fail(res,500,"Could not create a secure upload ticket.");
    }
  });

  router.post("/uploads/:uploadId/confirm", async (req,res) => {
    const uploadId=String(req.params.uploadId||"");
    if(!/^[a-f0-9-]{36}$/i.test(uploadId))return fail(res,400,"Invalid upload ID.");
    try {
      const pending=await pool.query("SELECT * FROM social_media_uploads WHERE id=$1 AND owner_id=$2",[uploadId,userId(req)]);
      if(!pending.rows.length)return fail(res,404,"Upload not found.");
      const row=pending.rows[0];
      if(row.status==="confirmed"){
        if(row.media_asset_id)return res.json({success:true,upload:{id:row.id,fileName:row.file_name,mimeType:row.mime_type,sizeBytes:Number(row.actual_bytes),format:row.cloudinary_format,status:"confirmed"},media:{id:row.media_asset_id,fileName:row.file_name,mimeType:row.mime_type,size:Number(row.actual_bytes),url:"/api/social/media/"+row.media_asset_id+"/content"}});
        if(row.profile_document_id)return res.json({success:true,upload:{id:row.id,fileName:row.file_name,mimeType:row.mime_type,sizeBytes:Number(row.actual_bytes),format:row.cloudinary_format,status:"confirmed"},document:{id:row.profile_document_id,title:row.document_title,fileName:row.file_name,mimeType:row.mime_type,sizeBytes:Number(row.actual_bytes)}});
        return fail(res,409,"Upload confirmation is still being finalized.");
      }
      if(new Date(row.expires_at).getTime()<Date.now())return fail(res,410,"Upload ticket expired. Request a new upload ticket.");
      const asset=await getUploadedAsset(row.cloudinary_public_id,row.resource_type,row.delivery_type);
      const actualBytes=Number(asset.bytes||0);
      if(asset.public_id!==row.cloudinary_public_id||asset.resource_type!==row.resource_type||asset.type!==row.delivery_type||!Number.isSafeInteger(actualBytes)||actualBytes<1||actualBytes>mediaUploadMaxBytes||actualBytes!==Number(row.expected_bytes)) {
        return fail(res,422,"Uploaded file did not match the approved upload metadata.");
      }
      const updated=await pool.query(
        "UPDATE social_media_uploads SET status='confirmed',actual_bytes=$3,cloudinary_format=$4,confirmed_at=NOW() WHERE id=$1 AND owner_id=$2 AND status='pending' RETURNING id,purpose,file_name,mime_type,actual_bytes,resource_type,delivery_type,cloudinary_public_id,cloudinary_format,confirmed_at",
        [uploadId,userId(req),actualBytes,String(asset.format||"").slice(0,12)]
      );
      if(!updated.rows.length)return fail(res,409,"Upload was already processed.");
      const saved=updated.rows[0];
      let media=null;
      if(!["marketplace","document"].includes(saved.purpose)){
        try{
          const mediaRow=await pool.query(
            "INSERT INTO social_media_assets(owner_id,file_name,mime_type,byte_size,content,cloudinary_public_id,cloudinary_resource_type,cloudinary_format,cloudinary_delivery_type,secure_url) VALUES($1,$2,$3,$4,NULL,$5,$6,$7,$8,NULL) RETURNING id,file_name,mime_type,byte_size,created_at",
            [userId(req),saved.file_name,saved.mime_type,actualBytes,saved.cloudinary_public_id,saved.resource_type,saved.cloudinary_format,saved.delivery_type]
          );
          media=mediaRow.rows[0];
          await pool.query("UPDATE social_media_uploads SET media_asset_id=$2 WHERE id=$1 AND owner_id=$3",[uploadId,media.id,userId(req)]);
        }catch(storageError){
          await pool.query("UPDATE social_media_uploads SET status='pending',actual_bytes=NULL,cloudinary_format=NULL,confirmed_at=NULL WHERE id=$1 AND owner_id=$2",[uploadId,userId(req)]).catch(()=>{});
          throw storageError;
        }
      }
      let document=null;
      if(saved.purpose==="document"){
        try{
          const docRow=await pool.query(
            "INSERT INTO social_profile_documents(owner_id,category,title,file_name,mime_type,byte_size,content,cloudinary_public_id,cloudinary_resource_type,cloudinary_format,cloudinary_delivery_type,issuer,issued_on,expires_on,notes) VALUES($1,$2,$3,$4,$5,$6,NULL,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id,category,title,file_name,mime_type,byte_size,created_at",
            [userId(req),row.document_category,row.document_title,saved.file_name,saved.mime_type,actualBytes,saved.cloudinary_public_id,saved.resource_type,saved.cloudinary_format,saved.delivery_type,row.document_issuer,row.document_issued_on,row.document_expires_on,row.document_notes]
          );
          document=docRow.rows[0];
          await pool.query("UPDATE social_media_uploads SET profile_document_id=$2 WHERE id=$1 AND owner_id=$3",[uploadId,document.id,userId(req)]);
        }catch(storageError){
          await pool.query("UPDATE social_media_uploads SET status='pending',actual_bytes=NULL,cloudinary_format=NULL,confirmed_at=NULL WHERE id=$1 AND owner_id=$2",[uploadId,userId(req)]).catch(()=>{});
          throw storageError;
        }
      }
      const previewUrl=getSignedDeliveryUrl(saved.cloudinary_public_id,saved.cloudinary_format,{resourceType:saved.resource_type,deliveryType:saved.delivery_type,attachment:false});
      return res.json({success:true,upload:{id:saved.id,purpose:saved.purpose,fileName:saved.file_name,mimeType:saved.mime_type,sizeBytes:Number(saved.actual_bytes),resourceType:saved.resource_type,deliveryType:saved.delivery_type,format:saved.cloudinary_format,status:"confirmed",previewUrl},...(media?{media:{id:media.id,fileName:media.file_name,mimeType:media.mime_type,size:Number(media.byte_size),createdAt:media.created_at,url:"/api/social/media/"+media.id+"/content"}}:{}),...(document?{document:{id:document.id,category:document.category,title:document.title,fileName:document.file_name,mimeType:document.mime_type,sizeBytes:Number(document.byte_size),createdAt:document.created_at}}:{})});
    } catch(error) {
      if(error?.http_code===404)return fail(res,422,"Cloudinary has not received this file yet.");
      return fail(res,502,"Could not verify the uploaded file with Cloudinary.");
    }
  });

  router.post("/uploads/:uploadId/cancel", async (req,res) => {
    const uploadId=String(req.params.uploadId||"");
    if(!/^[a-f0-9-]{36}$/i.test(uploadId))return fail(res,400,"Invalid upload ID.");
    try {
      const result=await pool.query("SELECT cloudinary_public_id,resource_type,delivery_type FROM social_media_uploads WHERE id=$1 AND owner_id=$2",[uploadId,userId(req)]);
      if(!result.rows.length)return fail(res,404,"Upload not found.");
      const asset=result.rows[0];
      await pool.query("DELETE FROM social_media_uploads WHERE id=$1 AND owner_id=$2",[uploadId,userId(req)]);
      let cleanupPending=false;
      try{await deleteAsset(asset.cloudinary_public_id,asset.resource_type,asset.delivery_type);}catch{cleanupPending=true;}
      return res.json({success:true,cancelled:true,storageCleanupPending:cleanupPending});
    }catch(error){return fail(res,500,"Could not cancel this upload.");}
  });

  // Moderator access is deliberately fail-closed and controlled by deployment
  // configuration, never by a client-supplied role or profile field.
  const moderatorIds = new Set(String(process.env.SOCIAL_MODERATOR_USER_IDS || "")
    .split(",").map(value => Number(value.trim())).filter(value => Number.isSafeInteger(value) && value > 0));
  const requireModerator = (req,res,next) => moderatorIds.has(userId(req))
    ? next()
    : fail(res,403,"Moderator access is not enabled for this account.");
  async function createNotification(recipientId,actorId,type,title,body="",resourceType="",resourceId=null,conversationId=null) {
    const recipient=Number(recipientId),actor=actorId==null?null:Number(actorId);
    if(!Number.isSafeInteger(recipient)||recipient<=0||recipient===actor)return;
    try {
      await pool.query(
        "INSERT INTO social_notifications(recipient_id,actor_id,type,title,body,resource_type,resource_id,conversation_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [recipient,actor,type,String(title).slice(0,160),String(body).slice(0,500),resourceType,resourceId,conversationId]
      );
    } catch(error) {
      // Notification persistence must not fail the primary social action.
    }
  }
  const conversationEventClients = new Map();
  async function publishConversationEvent(conversationId,eventType,payload) {
    try {
      const members=await pool.query("SELECT user_id FROM social_conversation_members WHERE conversation_id=$1",[conversationId]);
      const frame="event: "+eventType+"\ndata: "+JSON.stringify(payload)+"\n\n";
      for(const member of members.rows){
        const clients=conversationEventClients.get(Number(member.user_id));
        if(!clients)continue;
        for(const client of clients){
          if(client.conversationId===String(conversationId)&&!client.response.writableEnded&&!client.response.destroyed){
            try{client.response.write(frame);}catch(error){clients.delete(client);}
          }
        }
      }
    } catch(error) {
      // Realtime is best-effort; the durable message API remains authoritative.
    }
  }

  const allowedMediaTypes = new Set(["image/jpeg","image/png","image/gif","image/webp","video/mp4","video/webm","audio/mpeg","audio/wav","audio/ogg","audio/webm","application/pdf"]);
  function matchesMediaSignature(type, bytes) {
    if(type==="image/jpeg") return bytes.length>=3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
    if(type==="image/png") return bytes.length>=8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if(type==="image/gif") return bytes.length>=6 && ["GIF87a","GIF89a"].includes(bytes.subarray(0,6).toString("ascii"));
    if(type==="image/webp") return bytes.length>=12 && bytes.subarray(0,4).toString("ascii")==="RIFF" && bytes.subarray(8,12).toString("ascii")==="WEBP";
    if(type==="video/mp4") return bytes.length>=12 && bytes.subarray(4,8).toString("ascii")==="ftyp";
    if(type==="video/webm") return bytes.length>=4 && bytes.subarray(0,4).equals(Buffer.from([26,69,223,163]));
    if(type==="audio/webm") return bytes.length>=4 && bytes.subarray(0,4).equals(Buffer.from([26,69,223,163]));
    if(type==="audio/mpeg") return bytes.length>=3 && (bytes.subarray(0,3).toString("ascii")==="ID3" || (bytes[0]===255 && (bytes[1]&224)===224));
    if(type==="audio/wav") return bytes.length>=12 && bytes.subarray(0,4).toString("ascii")==="RIFF" && bytes.subarray(8,12).toString("ascii")==="WAVE";
    if(type==="audio/ogg") return bytes.length>=4 && bytes.subarray(0,4).toString("ascii")==="OggS";
    if(type==="application/pdf") return bytes.length>=5 && bytes.subarray(0,5).toString("ascii")==="%PDF-";
    return false;
  }


  const notificationTypes = new Set(["friend_request","friend_accepted","message","comment","reaction","event_rsvp"]);
  router.get("/notifications",async(req,res,next)=>{
    const limit=Math.min(50,Math.max(1,Number.parseInt(req.query.limit,10)||20));
    const before=validId(req.query.before)?Number(req.query.before):null;
    const unreadOnly=req.query.unreadOnly==="1"||req.query.unreadOnly==="true";
    const archived=req.query.archived==="1"||req.query.archived==="true";
    const type=String(req.query.type||"").trim();
    const search=String(req.query.q||"").trim().slice(0,120);
    if(type && !notificationTypes.has(type)) return fail(res,400,"Unsupported notification type.");
    try{
      const q=await pool.query(
        `SELECT id,actor_id,type,title,body,resource_type,resource_id,conversation_id,is_read,archived_at,created_at
         FROM social_notifications
         WHERE recipient_id=$1 AND deleted_at IS NULL
           AND (($2::boolean=TRUE AND archived_at IS NOT NULL) OR ($2::boolean=FALSE AND archived_at IS NULL))
           AND ($3::bigint IS NULL OR id<$3)
           AND ($4::boolean=FALSE OR is_read=FALSE)
           AND ($5::text='' OR type=$5)
           AND ($6::text='' OR POSITION(LOWER($6) IN LOWER(title||' '||body))>0)
         ORDER BY id DESC LIMIT $7`,
        [userId(req),archived,before,unreadOnly,type,search,limit+1]
      );
      const hasMore=q.rows.length>limit;
      const notifications=hasMore?q.rows.slice(0,limit):q.rows;
      const count=await pool.query("SELECT COUNT(*)::int AS unread_count FROM social_notifications WHERE recipient_id=$1 AND is_read=FALSE AND archived_at IS NULL AND deleted_at IS NULL",[userId(req)]);
      const total=await pool.query("SELECT COUNT(*)::int AS total_count FROM social_notifications WHERE recipient_id=$1 AND archived_at IS NULL AND deleted_at IS NULL",[userId(req)]);
      return res.json({success:true,notifications,unread_count:count.rows[0]?.unread_count||0,total_count:total.rows[0]?.total_count||0,limit,has_more:hasMore,next_before:notifications.length?notifications[notifications.length-1].id:null});
    }catch(error){return next(error);}
  });
  router.patch("/notifications/read",async(req,res,next)=>{
    const id=req.body?.notificationId;
    const isRead=req.body?.isRead===undefined?true:req.body.isRead;
    if(id!==undefined&&!validId(id))return fail(res,400,"Invalid notification ID.");
    if(typeof isRead!=="boolean")return fail(res,400,"isRead must be a boolean.");
    try{
      const q=id===undefined
        ? await pool.query("UPDATE social_notifications SET is_read=$2 WHERE recipient_id=$1 AND is_read<>$2 AND archived_at IS NULL AND deleted_at IS NULL RETURNING id",[userId(req),isRead])
        : await pool.query("UPDATE social_notifications SET is_read=$3 WHERE recipient_id=$1 AND id=$2 AND deleted_at IS NULL RETURNING id",[userId(req),id,isRead]);
      return res.json({success:true,updated_count:q.rowCount??q.rows.length,is_read:isRead});
    }catch(error){return next(error);}
  });
  router.patch("/notifications/:notificationId/archive",async(req,res,next)=>{
    if(!validId(req.params.notificationId))return fail(res,400,"Invalid notification ID.");
    const archived=req.body?.archived!==false;
    try{
      const q=await pool.query(
        "UPDATE social_notifications SET archived_at=CASE WHEN $3::boolean THEN NOW() ELSE NULL END WHERE recipient_id=$1 AND id=$2 AND deleted_at IS NULL RETURNING id,archived_at",
        [userId(req),req.params.notificationId,archived]
      );
      if(!q.rows.length)return fail(res,404,"Notification not found.");
      return res.json({success:true,notification:q.rows[0]});
    }catch(error){return next(error);}
  });
router.delete("/notifications/read",async(req,res,next)=>{
    try{
      const q=await pool.query("UPDATE social_notifications SET deleted_at=NOW() WHERE recipient_id=$1 AND is_read=TRUE AND deleted_at IS NULL RETURNING id",[userId(req)]);
      return res.json({success:true,deleted_count:q.rowCount??q.rows.length});
    }catch(error){return next(error);}
  });
  router.delete("/notifications/:notificationId",async(req,res,next)=>{
    if(!validId(req.params.notificationId))return fail(res,400,"Invalid notification ID.");
    try{
      const q=await pool.query("UPDATE social_notifications SET deleted_at=NOW() WHERE recipient_id=$1 AND id=$2 AND deleted_at IS NULL RETURNING id",[userId(req),req.params.notificationId]);
      if(!q.rows.length)return fail(res,404,"Notification not found.");
      return res.json({success:true,deleted_count:q.rowCount??q.rows.length});
    }catch(error){return next(error);}
  });

  router.post("/media", async (req,res,next) => {
    const fileName=String(req.body?.fileName||"upload").replace(/[\\/\\r\\n\\0]/g,"_").replace(/[^a-zA-Z0-9._ -]/g,"_").trim().slice(0,120)||"upload";
    const mimeType=String(req.body?.mimeType||"").toLowerCase().trim();
    const encoded=String(req.body?.dataBase64||"");
    if(!allowedMediaTypes.has(mimeType)) return fail(res,415,"Unsupported media type.");
    if(!encoded || encoded.length>Math.ceil(4194304*4/3)+8 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return fail(res,400,"Invalid base64 media data.");
    const bytes=Buffer.from(encoded,"base64");
    if(!bytes.length || bytes.length>4194304) return fail(res,413,"Media must be between 1 byte and 4 MiB.");
    if(bytes.toString("base64")!==encoded) return fail(res,400,"Media base64 encoding is not canonical.");
    if(!matchesMediaSignature(mimeType,bytes)) return fail(res,415,"File content does not match the declared media type.");
    let stored=null;
    try {
      if(getCloudinaryConfigStatus().configured) {
        const resourceType=mimeType.startsWith("image/")?"image":(mimeType.startsWith("video/")||mimeType.startsWith("audio/"))?"video":"raw";
        stored=await uploadBuffer(bytes,{resourceType,deliveryType:"authenticated",folder:"nkwasibwe-irhcf/social"});
      }
      const result=stored
        ? await pool.query(
          "INSERT INTO social_media_assets(owner_id,file_name,mime_type,byte_size,content,cloudinary_public_id,cloudinary_resource_type,cloudinary_format,cloudinary_delivery_type,secure_url) VALUES($1,$2,$3,$4,NULL,$5,$6,$7,$8,NULL) RETURNING id,file_name,mime_type,byte_size,created_at",
          [userId(req),fileName,mimeType,bytes.length,stored.publicId,stored.resourceType,stored.format,stored.deliveryType]
        )
        : await pool.query(
          "INSERT INTO social_media_assets(owner_id,file_name,mime_type,byte_size,content) VALUES($1,$2,$3,$4,$5) RETURNING id,file_name,mime_type,byte_size,created_at",
          [userId(req),fileName,mimeType,bytes.length,bytes]
        );
      const a=result.rows[0];
      return res.status(201).json({success:true,media:{id:a.id,fileName:a.file_name,mimeType:a.mime_type,size:a.byte_size,createdAt:a.created_at,url:"/api/social/media/"+a.id+"/content"}});
    } catch(error) {
      if(stored?.publicId) {
        try { await deleteAsset(stored.publicId,stored.resourceType,stored.deliveryType); }
        catch(cleanupError) { error.cleanupErrorCode=cleanupError.code||"CLOUDINARY_CLEANUP_FAILED"; }
      }
      return next(error);
    }
  });
  router.get("/media/:mediaId/content", async (req,res,next) => {
    if(!validId(req.params.mediaId)) return fail(res,400,"Invalid media ID.");
    try {
      const result=await pool.query(`SELECT a.id,a.file_name,a.mime_type,a.content,a.cloudinary_public_id,a.cloudinary_resource_type,a.cloudinary_format,a.cloudinary_delivery_type FROM social_media_assets a
       WHERE a.id=$1 AND (a.owner_id=$2 OR EXISTS(
        SELECT 1 FROM social_posts p
        WHERE p.media @> jsonb_build_array(jsonb_build_object('url','/api/social/media/'||a.id||'/content'))
          AND (p.visibility='public' OR p.author_id=$2 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=p.author_id)))
          AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$2))
       ) OR EXISTS(
        SELECT 1 FROM social_stories s
        WHERE s.media @> jsonb_build_array(jsonb_build_object('url','/api/social/media/'||a.id||'/content'))
          AND s.expires_at>NOW()
          AND (s.visibility='public' OR s.author_id=$2 OR
            (s.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=s.author_id)))
          AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE
            (b.blocker_id=$2 AND b.blocked_id=s.author_id) OR (b.blocker_id=s.author_id AND b.blocked_id=$2))
       ))`,[req.params.mediaId,userId(req)]);
      if(!result.rows.length) return fail(res,404,"Media not found.");
      const a=result.rows[0], disposition=req.query.download==="1"?"attachment":"inline";
      const name=String(a.file_name||"media").replace(/[^a-zA-Z0-9._ -]/g,"_").slice(0,120);
      if(a.cloudinary_public_id) {
        const format=String(a.cloudinary_format||"").toLowerCase();
        if(!/^[a-z0-9]{1,12}$/.test(format)) return fail(res,502,"Stored media format is unavailable.");
        const signedUrl=getSignedDeliveryUrl(a.cloudinary_public_id,format,{resourceType:a.cloudinary_resource_type||"image",deliveryType:a.cloudinary_delivery_type||"authenticated",attachment:req.query.download==="1"});
        res.set("Cache-Control","private, no-store");
        return res.redirect(302,signedUrl);
      }
      return res.status(200).set("Content-Type",a.mime_type).set("Content-Disposition",disposition+"; filename=\""+name+"\"").set("X-Content-Type-Options","nosniff").set("Cache-Control","private, max-age=300").send(a.content);
    } catch(error) { return next(error); }
  });
  router.get("/stories", async (req,res,next) => {
    try {
      const result=await pool.query(
        "SELECT s.id,s.author_id,COALESCE(p.display_name,u.name) AS author_name,s.body,s.media,s.visibility,s.created_at,s.expires_at,(s.author_id=$1) AS is_mine,(SELECT r.reaction FROM social_story_reactions r WHERE r.story_id=s.id AND r.user_id=$1) AS my_reaction,(SELECT COUNT(*)::int FROM social_story_views v WHERE v.story_id=s.id) AS view_count,(SELECT EXISTS(SELECT 1 FROM social_story_views v WHERE v.story_id=s.id AND v.viewer_id=$1)) AS viewed_by_me FROM social_stories s JOIN users u ON u.id=s.author_id LEFT JOIN social_profiles p ON p.user_id=s.author_id WHERE s.expires_at>NOW() AND (s.author_id=$1 OR s.visibility='public' OR (s.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=s.author_id))) AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=s.author_id) OR (b.blocker_id=s.author_id AND b.blocked_id=$1)) ORDER BY s.created_at DESC,s.id DESC LIMIT 100",
        [userId(req)]
      );
      return res.json({success:true,stories:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/stories", async (req,res,next) => {
    const body=String(req.body?.body||"").trim().slice(0,1000);
    const rawIds=Array.isArray(req.body?.mediaIds)?req.body.mediaIds:[];
    const mediaIds=rawIds.map(Number);
    const requestedVisibility=req.body?.visibility;
    if(requestedVisibility!==undefined&&!['public','friends','private'].includes(requestedVisibility))return fail(res,400,"Unsupported story audience.");
    if(mediaIds.length>4||mediaIds.some(id=>!Number.isSafeInteger(id)||id<=0)||new Set(mediaIds).size!==mediaIds.length) return fail(res,400,"Choose up to four distinct valid uploaded media items.");
    if(!body&&!mediaIds.length) return fail(res,400,"A story needs text or media.");
    try {
      const privacy=await pool.query("SELECT story_default_audience FROM social_privacy_settings WHERE user_id=$1",[userId(req)]);
      const visibility=String(requestedVisibility||privacy.rows[0]?.story_default_audience||"friends");
      if(!["public","friends","private"].includes(visibility))return fail(res,400,"Unsupported story audience.");
      let media=[];
      if(mediaIds.length){
        const assets=await pool.query(
          "SELECT id,file_name,mime_type,byte_size FROM social_media_assets WHERE owner_id=$1 AND id=ANY($2::bigint[])",
          [userId(req),mediaIds]
        );
        if(assets.rows.length!==mediaIds.length) return fail(res,404,"One or more uploaded media items were not found.");
        media=assets.rows.map(a=>({id:String(a.id),fileName:a.file_name,mimeType:a.mime_type,size:a.byte_size,url:"/api/social/media/"+a.id+"/content"}));
      }
      const result=await pool.query(
        "INSERT INTO social_stories(author_id,body,media,visibility,expires_at) VALUES($1,$2,$3::jsonb,$4,NOW()+INTERVAL '24 hours') RETURNING id,author_id,body,media,visibility,created_at,expires_at",
        [userId(req),body,JSON.stringify(media),visibility]
      );
      return res.status(201).json({success:true,story:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.post("/stories/:storyId/view", async (req,res,next) => {
    if(!validId(req.params.storyId))return fail(res,400,"Invalid story ID.");
    try{
      const visible=await pool.query(
        "SELECT s.id,s.author_id FROM social_stories s WHERE s.id=$1 AND s.expires_at>NOW() AND (s.author_id=$2 OR s.visibility='public' OR (s.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=s.author_id))) AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=s.author_id) OR (b.blocker_id=s.author_id AND b.blocked_id=$2))",
        [req.params.storyId,userId(req)]
      );
      if(!visible.rows.length)return fail(res,404,"Story not found.");
      if(Number(visible.rows[0].author_id)===Number(userId(req)))return res.json({success:true,viewed:false,ownStory:true});
      await pool.query(
        "INSERT INTO social_story_views(story_id,viewer_id,viewed_at) VALUES($1,$2,NOW()) ON CONFLICT(story_id,viewer_id) DO UPDATE SET viewed_at=NOW()",
        [req.params.storyId,userId(req)]
      );
      return res.json({success:true,viewed:true});
    }catch(error){return next(error);}
  });

  router.get("/stories/:storyId/views", async (req,res,next) => {
    if(!validId(req.params.storyId))return fail(res,400,"Invalid story ID.");
    try{
      const owner=await pool.query("SELECT id FROM social_stories WHERE id=$1 AND author_id=$2 AND expires_at>NOW()",[req.params.storyId,userId(req)]);
      if(!owner.rows.length)return fail(res,404,"Story not found.");
      const result=await pool.query(
        "SELECT v.viewer_id,COALESCE(p.display_name,u.name) AS viewer_name,v.viewed_at FROM social_story_views v JOIN users u ON u.id=v.viewer_id LEFT JOIN social_profiles p ON p.user_id=u.id WHERE v.story_id=$1 ORDER BY v.viewed_at DESC LIMIT 200",
        [req.params.storyId]
      );
      return res.json({success:true,viewers:result.rows});
    }catch(error){return next(error);}
  });

  router.put("/stories/:storyId/reaction", async (req,res,next) => {
    if(!validId(req.params.storyId))return fail(res,400,"Invalid story ID.");
    const reaction=String(req.body?.reaction||"").toLowerCase();
    if(!["none","like","love","laugh","wow","sad","angry"].includes(reaction))return fail(res,400,"Unsupported story reaction.");
    try {
      const visible=await pool.query(
        "SELECT s.id,s.author_id FROM social_stories s WHERE s.id=$1 AND s.expires_at>NOW() AND (s.author_id=$2 OR s.visibility='public' OR (s.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=s.author_id))) AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=s.author_id) OR (b.blocker_id=s.author_id AND b.blocked_id=$2))",
        [req.params.storyId,userId(req)]
      );
      if(!visible.rows.length)return fail(res,404,"Story not found.");
      if(reaction==="none"){
        await pool.query("DELETE FROM social_story_reactions WHERE story_id=$1 AND user_id=$2",[req.params.storyId,userId(req)]);
        return res.json({success:true,reaction:null});
      }
      const result=await pool.query(
        "INSERT INTO social_story_reactions(story_id,user_id,reaction) VALUES($1,$2,$3) ON CONFLICT(story_id,user_id) DO UPDATE SET reaction=EXCLUDED.reaction,created_at=NOW() RETURNING reaction",
        [req.params.storyId,userId(req),reaction]
      );
      return res.json({success:true,reaction:result.rows[0].reaction});
    } catch(error){return next(error);}
  });

  router.delete("/stories/:storyId", async (req,res,next) => {
    if(!validId(req.params.storyId)) return fail(res,400,"Invalid story ID.");
    try {
      const result=await pool.query("DELETE FROM social_stories WHERE id=$1 AND author_id=$2 RETURNING id",[req.params.storyId,userId(req)]);
      if(!result.rows.length) return fail(res,404,"Story not found.");
      return res.json({success:true,deletedId:Number(result.rows[0].id)});
    } catch(error){return next(error);}
  });

  router.get("/profile", async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT u.id, COALESCE(p.display_name,u.name) AS display_name, COALESCE(p.bio,'') AS bio,
                COALESCE(p.interests,'[]'::jsonb) AS interests, COALESCE(p.dislikes,'[]'::jsonb) AS dislikes,
                COALESCE(p.wishes,'[]'::jsonb) AS wishes, COALESCE(p.personal_statement,'') AS personal_statement,
                COALESCE(p.education,'[]'::jsonb) AS education, COALESCE(p.skills,'[]'::jsonb) AS skills,
                COALESCE(p.languages,'[]'::jsonb) AS languages, COALESCE(p.employment_history,'[]'::jsonb) AS employment_history,
                p.avatar_url, COALESCE(p.visibility,'public') AS visibility
         FROM users u LEFT JOIN social_profiles p ON p.user_id=u.id WHERE u.id=$1`,
        [userId(req)]
      );
      if (!result.rows[0]) return fail(res,404,"Profile not found.");
      return res.json({ success:true, profile:result.rows[0] });
    } catch (error) { return next(error); }
  });

  router.put("/profile", async (req, res, next) => {
    try {
      const displayName = String(req.body?.displayName || "").trim().slice(0,80);
      const bio = String(req.body?.bio || "").trim().slice(0,500);
      const cleanList = value => Array.isArray(value) ? value.map(item=>String(item||"").trim().slice(0,120)).filter(Boolean).slice(0,30) : [];
      const interests=cleanList(req.body?.interests), dislikes=cleanList(req.body?.dislikes), wishes=cleanList(req.body?.wishes);
      const personalStatement=String(req.body?.personalStatement||"").trim().slice(0,4000);
      const education=cleanList(req.body?.education), skills=cleanList(req.body?.skills), languages=cleanList(req.body?.languages), employmentHistory=cleanList(req.body?.employmentHistory);
      const avatarUrl = req.body?.avatarUrl == null ? null : String(req.body.avatarUrl).trim().slice(0,2000);
      const visibility = ["public","friends","private"].includes(req.body?.visibility) ? req.body.visibility : "public";
      if (!displayName) return fail(res,400,"displayName is required.");
      if (avatarUrl && !/^https:\/\//i.test(avatarUrl)) return fail(res,400,"avatarUrl must use HTTPS.");
      const result = await pool.query(
        `INSERT INTO social_profiles(user_id,display_name,bio,interests,dislikes,wishes,personal_statement,education,skills,languages,employment_history,avatar_url,visibility)
         VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13)
         ON CONFLICT(user_id) DO UPDATE SET display_name=EXCLUDED.display_name,bio=EXCLUDED.bio,interests=EXCLUDED.interests,dislikes=EXCLUDED.dislikes,wishes=EXCLUDED.wishes,personal_statement=EXCLUDED.personal_statement,education=EXCLUDED.education,skills=EXCLUDED.skills,languages=EXCLUDED.languages,employment_history=EXCLUDED.employment_history,avatar_url=EXCLUDED.avatar_url,visibility=EXCLUDED.visibility,updated_at=NOW()
         RETURNING user_id,display_name,bio,interests,dislikes,wishes,personal_statement,education,skills,languages,employment_history,avatar_url,visibility`,
        [userId(req),displayName,bio,JSON.stringify(interests),JSON.stringify(dislikes),JSON.stringify(wishes),personalStatement,JSON.stringify(education),JSON.stringify(skills),JSON.stringify(languages),JSON.stringify(employmentHistory),avatarUrl,visibility]
      );
      return res.json({ success:true, profile:result.rows[0] });
    } catch (error) { return next(error); }
  });

  const profileDocumentTypes = new Set(["diploma","certificate","insurance","social-security","mutuelle","property-title","driving-permit","cv","essay","national-id","passport","tax","bank","medical","employment","education","other"]);
  router.get("/profile/documents",async(req,res,next)=>{try{const q=await pool.query("SELECT id,category,title,file_name,mime_type,byte_size,issuer,issued_on,expires_on,notes,created_at FROM social_profile_documents WHERE owner_id=$1 ORDER BY created_at DESC,id DESC",[userId(req)]);return res.json({success:true,documents:q.rows});}catch(e){return next(e);}});
  router.post("/profile/documents",async(req,res,next)=>{
    const category=String(req.body?.category||"other").trim().toLowerCase().slice(0,80),title=String(req.body?.title||"").trim().slice(0,160);
    const fileName=String(req.body?.fileName||"document").replace(/[\\/\r\n\0]/g,"_").replace(/[^a-zA-Z0-9._ -]/g,"_").trim().slice(0,120)||"document";
    const mimeType=String(req.body?.mimeType||"").toLowerCase().trim(),encoded=String(req.body?.dataBase64||"");
    const issuer=String(req.body?.issuer||"").trim().slice(0,160),notes=String(req.body?.notes||"").trim().slice(0,1000);
    const dateValue=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||""))?String(v):null;
    if(!profileDocumentTypes.has(category)||!title)return fail(res,400,"Choose a valid document type and title.");
    if(!["application/pdf","image/jpeg","image/png","image/webp"].includes(mimeType))return fail(res,415,"Documents must be PDF, JPEG, PNG or WebP.");
    if(!encoded||encoded.length>Math.ceil(4194304*4/3)+8||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))return fail(res,400,"Invalid base64 document data.");
    const bytes=Buffer.from(encoded,"base64");if(!bytes.length||bytes.length>4194304)return fail(res,413,"Document must be between 1 byte and 4 MiB.");
    if(bytes.toString("base64")!==encoded)return fail(res,400,"Base64 encoding is not canonical.");
    const valid=mimeType==="application/pdf"?bytes.subarray(0,5).toString("ascii")==="%PDF-":mimeType==="image/jpeg"?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:mimeType==="image/png"?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes.subarray(0,4).toString("ascii")==="RIFF"&&bytes.subarray(8,12).toString("ascii")==="WEBP";
    if(!valid)return fail(res,415,"File content does not match the declared type.");
    let stored=null;
    try{
      if(getCloudinaryConfigStatus().configured){
        const resourceType=mimeType.startsWith("image/")?"image":"raw";
        stored=await uploadBuffer(bytes,{resourceType,deliveryType:"authenticated",folder:"nkwasibwe-irhcf/profile-documents"});
      }
      const q=stored
        ? await pool.query("INSERT INTO social_profile_documents(owner_id,category,title,file_name,mime_type,byte_size,content,cloudinary_public_id,cloudinary_resource_type,cloudinary_format,cloudinary_delivery_type,issuer,issued_on,expires_on,notes) VALUES($1,$2,$3,$4,$5,$6,NULL,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id,category,title,file_name,mime_type,byte_size,issuer,issued_on,expires_on,notes,created_at",[userId(req),category,title,fileName,mimeType,bytes.length,stored.publicId,stored.resourceType,stored.format,stored.deliveryType,issuer,dateValue(req.body?.issuedOn),dateValue(req.body?.expiresOn),notes])
        : await pool.query("INSERT INTO social_profile_documents(owner_id,category,title,file_name,mime_type,byte_size,content,issuer,issued_on,expires_on,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,category,title,file_name,mime_type,byte_size,issuer,issued_on,expires_on,notes,created_at",[userId(req),category,title,fileName,mimeType,bytes.length,bytes,issuer,dateValue(req.body?.issuedOn),dateValue(req.body?.expiresOn),notes]);
      return res.status(201).json({success:true,document:q.rows[0]});
    }catch(e){
      if(stored?.publicId){try{await deleteAsset(stored.publicId,stored.resourceType,stored.deliveryType);}catch(cleanupError){e.cleanupErrorCode=cleanupError.code||"CLOUDINARY_CLEANUP_FAILED";}}
      return next(e);
    }
  });
  router.get("/profile/documents/:documentId/content",async(req,res,next)=>{
    if(!validId(req.params.documentId))return fail(res,400,"Invalid document ID.");
    try{
      const q=await pool.query("SELECT file_name,mime_type,content,cloudinary_public_id,cloudinary_resource_type,cloudinary_format,cloudinary_delivery_type FROM social_profile_documents WHERE id=$1 AND owner_id=$2",[req.params.documentId,userId(req)]);
      if(!q.rows.length)return fail(res,404,"Document not found.");
      const d=q.rows[0],name=String(d.file_name||"document").replace(/[^a-zA-Z0-9._ -]/g,"_").slice(0,120);
      if(d.cloudinary_public_id){
        const format=String(d.cloudinary_format||"").toLowerCase();
        if(!/^[a-z0-9]{1,12}$/.test(format))return fail(res,502,"Stored document format is unavailable.");
        const signedUrl=getSignedDeliveryUrl(d.cloudinary_public_id,format,{resourceType:d.cloudinary_resource_type||"raw",deliveryType:d.cloudinary_delivery_type||"authenticated",attachment:true});
        res.set("Cache-Control","private, no-store");
        return res.redirect(302,signedUrl);
      }
      return res.status(200).set("Content-Type",d.mime_type).set("Content-Disposition",'attachment; filename="'+name+'"').set("X-Content-Type-Options","nosniff").set("Cache-Control","private, no-store").send(d.content);
    }catch(e){return next(e);}
  });
  router.delete("/profile/documents/:documentId",async(req,res,next)=>{
    if(!validId(req.params.documentId))return fail(res,400,"Invalid document ID.");
    try{
      const q=await pool.query("DELETE FROM social_profile_documents WHERE id=$1 AND owner_id=$2 RETURNING id,cloudinary_public_id,cloudinary_resource_type,cloudinary_delivery_type",[req.params.documentId,userId(req)]);
      if(!q.rows.length)return fail(res,404,"Document not found.");
      const d=q.rows[0];
      if(d.cloudinary_public_id){try{await deleteAsset(d.cloudinary_public_id,d.cloudinary_resource_type||"raw",d.cloudinary_delivery_type||"authenticated");}catch(cleanupError){return res.json({success:true,deletedDocumentId:Number(d.id),storageCleanupPending:true});}}
      return res.json({success:true,deletedDocumentId:Number(d.id)});
    }catch(e){return next(e);}
  });

  router.get("/feed", async (req, res, next) => {
    try {
      const limit = Math.min(50,Math.max(1,Number.parseInt(req.query.limit,10)||20));
      const beforeId = validId(req.query.beforeId) ? Number(req.query.beforeId) : null;
      const sort = ["latest","following","trending"].includes(String(req.query.sort||"")) ? String(req.query.sort) : "latest";
      const search = String(req.query.q||"").trim().slice(0,80);
      const result = await pool.query(
        `SELECT p.id,p.author_id,p.body,p.media,p.visibility,p.created_at,p.updated_at,
                COALESCE(sp.display_name,u.name) AS author_name,
                (p.author_id=$1) AS is_mine,
                EXISTS(SELECT 1 FROM social_saved_posts saved WHERE saved.post_id=p.id AND saved.user_id=$1) AS is_saved,
                (SELECT COUNT(*)::int FROM social_post_comments c WHERE c.post_id=p.id) AS comment_count,
                (SELECT COUNT(*)::int FROM social_post_reactions r WHERE r.post_id=p.id) AS reaction_count,
                COALESCE((SELECT json_agg(json_build_object('id',c.id,'author_name',COALESCE(csp.display_name,cu.name),'body',c.body,'created_at',c.created_at) ORDER BY c.created_at ASC) FROM social_post_comments c JOIN users cu ON cu.id=c.author_id LEFT JOIN social_profiles csp ON csp.user_id=cu.id WHERE c.post_id=p.id),'[]'::json) AS comments,
                EXISTS(SELECT 1 FROM social_post_reactions r WHERE r.post_id=p.id AND r.user_id=$1) AS reacted_by_me,
                (SELECT r.reaction FROM social_post_reactions r WHERE r.post_id=p.id AND r.user_id=$1) AS my_reaction,
                (SELECT json_build_object('id',original.id,'author_id',original.author_id,'author_name',COALESCE(original_profile.display_name,original_user.name),'body',original.body,'media',original.media,'created_at',original.created_at)
                   FROM social_posts original JOIN users original_user ON original_user.id=original.author_id
                   LEFT JOIN social_profiles original_profile ON original_profile.user_id=original.author_id
                  WHERE original.id=p.shared_post_id
                    AND (original.visibility='public' OR original.author_id=$1 OR (original.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=original.author_id)))
                    AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=original.author_id) OR (b.blocker_id=original.author_id AND b.blocked_id=$1))) AS shared_post,
                (SELECT json_build_object(
                  'question',pl.question,
                  'options',pl.options,
                  'votes',(SELECT COALESCE(json_agg(json_build_object('option_index',v.option_index,'count',v.vote_count) ORDER BY v.option_index),'[]'::json)
                           FROM (SELECT option_index,COUNT(*)::int AS vote_count FROM social_poll_votes WHERE post_id=pl.post_id GROUP BY option_index) v),
                  'my_vote',(SELECT pv.option_index FROM social_poll_votes pv WHERE pv.post_id=pl.post_id AND pv.user_id=$1)
                ) FROM social_post_polls pl WHERE pl.post_id=p.id) AS poll
         FROM social_posts p JOIN users u ON u.id=p.author_id
         LEFT JOIN social_profiles sp ON sp.user_id=u.id
         WHERE (p.visibility='public' OR p.author_id=$1 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=p.author_id)))
           AND ($2::bigint IS NULL OR p.id<$2)
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE
             (b.blocker_id=$1 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$1))
           AND (p.shared_post_id IS NULL OR EXISTS(
             SELECT 1 FROM social_posts original WHERE original.id=p.shared_post_id
               AND (original.visibility='public' OR original.author_id=$1 OR (original.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=original.author_id)))
               AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=original.author_id) OR (b.blocker_id=original.author_id AND b.blocked_id=$1))))
           AND ($4 <> 'following' OR p.author_id=$1 OR EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=p.author_id))
           AND ($5='' OR POSITION(LOWER($5) IN LOWER(p.body))>0 OR POSITION(LOWER($5) IN LOWER(COALESCE(sp.display_name,u.name)))>0)
         ORDER BY CASE WHEN $4='trending' THEN
           ((SELECT COUNT(*) FROM social_post_reactions score_r WHERE score_r.post_id=p.id)*3 +
            (SELECT COUNT(*) FROM social_post_comments score_c WHERE score_c.post_id=p.id)*2)
           ELSE 0 END DESC,p.id DESC LIMIT $3`,
        [userId(req),beforeId,limit,sort,search]
      );
      return res.json({success:true,posts:result.rows,nextBeforeId:result.rows.length===limit?result.rows[result.rows.length-1].id:null});
    } catch (error) { return next(error); }
  });

  router.get("/short-videos", async (req,res,next) => {
    try {
      const limit=Math.min(30,Math.max(1,Number.parseInt(req.query.limit,10)||12));
      const beforeId=validId(req.query.beforeId)?Number(req.query.beforeId):null;
      const result=await pool.query(
        `SELECT p.id,p.author_id,p.body,p.media,p.visibility,p.created_at,
                COALESCE(sp.display_name,u.name) AS author_name,
                (p.author_id=$1) AS is_mine,
                (SELECT COUNT(*)::int FROM social_post_reactions r WHERE r.post_id=p.id) AS reaction_count,
                (SELECT COUNT(*)::int FROM social_post_comments c WHERE c.post_id=p.id) AS comment_count,
                EXISTS(SELECT 1 FROM social_post_reactions r WHERE r.post_id=p.id AND r.user_id=$1) AS reacted_by_me,
                (SELECT r.reaction FROM social_post_reactions r WHERE r.post_id=p.id AND r.user_id=$1) AS my_reaction
           FROM social_posts p JOIN users u ON u.id=p.author_id
           LEFT JOIN social_profiles sp ON sp.user_id=u.id
          WHERE (p.visibility='public' OR p.author_id=$1 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=p.author_id)))
            AND ($2::bigint IS NULL OR p.id<$2)
            AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.media) AS asset WHERE asset->>'mimeType' LIKE 'video/%')
            AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$1))
          ORDER BY p.id DESC LIMIT $3`,
        [userId(req),beforeId,limit]
      );
      return res.json({success:true,videos:result.rows,nextBeforeId:result.rows.length===limit?result.rows[result.rows.length-1].id:null});
    } catch(error){return next(error);}
  });

  router.post("/posts", async (req, res, next) => {
    try {
      const body = String(req.body?.body || "").trim();
      const media = Array.isArray(req.body?.media) ? req.body.media.slice(0,10) : [];
      const visibility = ["public","friends","private"].includes(req.body?.visibility) ? req.body.visibility : "public";
      let poll=null;
      if(req.body?.poll!==undefined && req.body?.poll!==null){
        const question=String(req.body.poll.question||"").trim();
        const options=Array.isArray(req.body.poll.options)?req.body.poll.options.map(x=>String(x||"").trim()).filter(Boolean):[];
        if(question.length<1||question.length>240||options.length<2||options.length>6||options.some(x=>x.length>120)||new Set(options.map(x=>x.toLocaleLowerCase())).size!==options.length)
          return fail(res,400,"A poll needs a 1–240 character question and 2–6 unique options of at most 120 characters each.");
        poll={question,options};
      }
      if (!body && media.length===0 && !poll) return fail(res,400,"A post needs text, media, or a poll.");
      if (body.length>5000) return fail(res,400,"Post text cannot exceed 5000 characters.");
      if (media.some(item => !item || typeof item!=="object" || typeof item.url!=="string" || !((/^https:\/\//i.test(item.url)) || (/^\/api\/social\/media\/\d+\/content$/.test(item.url))) || item.url.length>2000)) {
        return fail(res,400,"Each media item must use HTTPS or a first-party uploaded media URL.");
      }
      const client=typeof pool.connect==="function"?await pool.connect():null;
      const db=client||pool;
      try{
        if(client) await db.query("BEGIN");
        const result = await db.query(
          "INSERT INTO social_posts(author_id,body,media,visibility) VALUES($1,$2,$3::jsonb,$4) RETURNING id,author_id,body,media,visibility,created_at,updated_at",
          [userId(req),body,JSON.stringify(media),visibility]
        );
        if(poll) await db.query("INSERT INTO social_post_polls(post_id,question,options) VALUES($1,$2,$3::jsonb)",[result.rows[0].id,poll.question,JSON.stringify(poll.options)]);
        if(client) await db.query("COMMIT");
        return res.status(201).json({success:true,post:{...result.rows[0],poll}});
      }catch(error){if(client) await db.query("ROLLBACK");throw error;}
      finally{if(client) client.release();}
    } catch (error) { return next(error); }
  });


  router.post("/posts/:postId/repost", async (req,res,next) => {
    if(!validId(req.params.postId)) return fail(res,400,"Invalid post ID.");
    const body=String(req.body?.body||"").trim();
    if(body.length>1000) return fail(res,400,"Repost commentary cannot exceed 1000 characters.");
    try {
      const original=await pool.query(
        `SELECT p.id,p.author_id,p.visibility FROM social_posts p
         WHERE p.id=$1
           AND (p.visibility='public' OR p.author_id=$2 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=p.author_id)))
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$2))`,
        [req.params.postId,userId(req)]
      );
      if(!original.rows.length) return fail(res,404,"Post not found.");
      if(Number(original.rows[0].author_id)===userId(req)) return fail(res,400,"You cannot repost your own post.");
      const duplicate=await pool.query("SELECT id FROM social_posts WHERE author_id=$1 AND shared_post_id=$2 LIMIT 1",[userId(req),req.params.postId]);
      if(duplicate.rows.length) return fail(res,409,"You have already reposted this post.");
      const created=await pool.query(
        "INSERT INTO social_posts(author_id,body,media,visibility,shared_post_id) VALUES($1,$2,'[]'::jsonb,$3,$4) ON CONFLICT(author_id,shared_post_id) WHERE shared_post_id IS NOT NULL DO NOTHING RETURNING id,author_id,body,media,visibility,shared_post_id,created_at,updated_at",
        [userId(req),body,original.rows[0].visibility,req.params.postId]
      );
      if(!created.rows.length) return fail(res,409,"You have already reposted this post.");
      return res.status(201).json({success:true,post:created.rows[0]});
    } catch(error) { return next(error); }
  });

  router.get("/saved-posts", async (req,res,next) => {
    const limit=Math.min(50,Math.max(1,Number.parseInt(req.query.limit,10)||20));
    const beforeId=validId(req.query.beforeId)?Number(req.query.beforeId):null;
    try{
      const result=await pool.query(
        `SELECT p.id,p.author_id,p.body,p.media,p.visibility,p.created_at,p.updated_at,
          COALESCE(sp.display_name,u.name) AS author_name,(p.author_id=$1) AS is_mine,TRUE AS is_saved,
          (SELECT COUNT(*)::int FROM social_post_comments c WHERE c.post_id=p.id) AS comment_count,
          (SELECT COUNT(*)::int FROM social_post_reactions r WHERE r.post_id=p.id) AS reaction_count,
          EXISTS(SELECT 1 FROM social_post_reactions r WHERE r.post_id=p.id AND r.user_id=$1) AS reacted_by_me,
          (SELECT r.reaction FROM social_post_reactions r WHERE r.post_id=p.id AND r.user_id=$1) AS my_reaction,
          (SELECT json_build_object('question',pl.question,'options',pl.options,
            'votes',(SELECT COALESCE(json_agg(json_build_object('option_index',v.option_index,'count',v.vote_count) ORDER BY v.option_index),'[]'::json)
              FROM (SELECT option_index,COUNT(*)::int AS vote_count FROM social_poll_votes WHERE post_id=pl.post_id GROUP BY option_index) v),
            'my_vote',(SELECT pv.option_index FROM social_poll_votes pv WHERE pv.post_id=pl.post_id AND pv.user_id=$1))
           FROM social_post_polls pl WHERE pl.post_id=p.id) AS poll
         FROM social_saved_posts saved JOIN social_posts p ON p.id=saved.post_id JOIN users u ON u.id=p.author_id
         LEFT JOIN social_profiles sp ON sp.user_id=u.id
         WHERE saved.user_id=$1 AND ($2::bigint IS NULL OR p.id<$2)
           AND (p.visibility='public' OR p.author_id=$1 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=p.author_id)))
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$1))
         ORDER BY p.id DESC LIMIT $3`,
        [userId(req),beforeId,limit]
      );
      return res.json({success:true,posts:result.rows,nextBeforeId:result.rows.length===limit?result.rows[result.rows.length-1].id:null});
    }catch(error){return next(error);}
  });

  router.put("/posts/:postId/save", async (req,res,next) => {
    if(!validId(req.params.postId))return fail(res,400,"Invalid post ID.");
    const save=req.body?.saved!==false;
    try{
      const visible=await pool.query(
        `SELECT p.id FROM social_posts p WHERE p.id=$1 AND
          (p.visibility='public' OR p.author_id=$2 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=p.author_id)))
          AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$2))`,
        [req.params.postId,userId(req)]
      );
      if(!visible.rows.length)return fail(res,404,"Post not found.");
      if(save)await pool.query("INSERT INTO social_saved_posts(user_id,post_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[userId(req),req.params.postId]);
      else await pool.query("DELETE FROM social_saved_posts WHERE user_id=$1 AND post_id=$2",[userId(req),req.params.postId]);
      return res.json({success:true,saved:save});
    }catch(error){return next(error);}
  });

  router.post("/posts/:postId/vote", async (req,res,next) => {
    if(!validId(req.params.postId)) return fail(res,400,"Invalid post ID.");
    const optionIndex=Number(req.body?.optionIndex);
    if(!Number.isInteger(optionIndex)||optionIndex<0||optionIndex>5) return fail(res,400,"Choose a valid poll option.");
    try{
      const pollResult=await pool.query("SELECT question,options FROM social_post_polls WHERE post_id=$1",[req.params.postId]);
      if(!pollResult.rows.length) return fail(res,404,"Poll not found.");
      const poll=pollResult.rows[0];
      if(optionIndex>=poll.options.length) return fail(res,400,"Choose an option that exists in this poll.");
      const visible=await pool.query(
        `SELECT 1 FROM social_posts p WHERE p.id=$1 AND
          (p.visibility='public' OR p.author_id=$2 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=p.author_id))
           OR p.visibility='private' AND p.author_id=$2)
          AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$2))`,
        [req.params.postId,userId(req)]
      );
      if(!visible.rows.length) return fail(res,404,"Poll not found.");
      await pool.query(
        "INSERT INTO social_poll_votes(post_id,user_id,option_index) VALUES($1,$2,$3) ON CONFLICT(post_id,user_id) DO UPDATE SET option_index=EXCLUDED.option_index,created_at=NOW()",
        [req.params.postId,userId(req),optionIndex]
      );
      return res.json({success:true,voted:optionIndex});
    }catch(error){return next(error);}
  });

  router.get("/community-events", async (req,res,next) => {
    const limit=Math.min(50,Math.max(1,Number.parseInt(req.query.limit,10)||20));
    const before=req.query.before;
    try{
      const result=await pool.query(
        `SELECT e.id,e.creator_id,e.title,e.description,e.location,e.starts_at,e.ends_at,e.visibility,e.created_at,
          COALESCE(r.going_count,0)::int AS going_count,
          COALESCE(r.interested_count,0)::int AS interested_count,
          mine.response AS my_response
         FROM social_events e
         LEFT JOIN LATERAL (SELECT COUNT(*) FILTER(WHERE response='going') AS going_count,
           COUNT(*) FILTER(WHERE response='interested') AS interested_count
           FROM social_event_rsvps WHERE event_id=e.id) r ON TRUE
         LEFT JOIN social_event_rsvps mine ON mine.event_id=e.id AND mine.user_id=$1
         WHERE (e.visibility='public' OR e.creator_id=$1 OR
           (e.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=e.creator_id)))
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE
             (b.blocker_id=$1 AND b.blocked_id=e.creator_id) OR (b.blocker_id=e.creator_id AND b.blocked_id=$1))
           AND ($2::timestamptz IS NULL OR e.starts_at<$2::timestamptz)
         ORDER BY e.starts_at ASC,e.id ASC LIMIT $3`,
        [userId(req),before||null,limit]
      );
      return res.json({success:true,events:result.rows});
    }catch(error){return next(error);}
  });

  router.post("/community-events", async (req,res,next) => {
    const title=String(req.body?.title||"").trim();
    const description=String(req.body?.description||"").trim();
    const location=String(req.body?.location||"").trim();
    const startsAt=String(req.body?.startsAt||"");
    const endsAt=String(req.body?.endsAt||"");
    const startMs=Date.parse(startsAt),endMs=Date.parse(endsAt);
    const visibility=["public","friends","private"].includes(req.body?.visibility)?req.body.visibility:"public";
    if(!title||title.length>160||description.length>5000||location.length>200||
       !Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<=startMs)
      return fail(res,400,"Provide a title, valid start/end dates (end after start), and valid description/location lengths.");
    try{
      const result=await pool.query(
        "INSERT INTO social_events(creator_id,title,description,location,starts_at,ends_at,visibility) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,creator_id,title,description,location,starts_at,ends_at,visibility,created_at",
        [userId(req),title,description,location,new Date(startMs).toISOString(),new Date(endMs).toISOString(),visibility]
      );
      return res.status(201).json({success:true,event:result.rows[0]});
    }catch(error){return next(error);}
  });

  router.put("/community-events/:eventId/rsvp", async (req,res,next) => {
    if(!validId(req.params.eventId))return fail(res,400,"Invalid event ID.");
    const response=req.body?.response;
    if(!["going","interested","not_going"].includes(response))return fail(res,400,"Choose going, interested, or not_going.");
    try{
      const visible=await pool.query(
        `SELECT e.id,e.creator_id FROM social_events e WHERE e.id=$1 AND
         (e.visibility='public' OR e.creator_id=$2 OR (e.visibility='friends' AND EXISTS(
           SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=e.creator_id)))
         AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE
           (b.blocker_id=$2 AND b.blocked_id=e.creator_id) OR (b.blocker_id=e.creator_id AND b.blocked_id=$2))`,
        [req.params.eventId,userId(req)]
      );
      if(!visible.rows.length)return fail(res,404,"Event not found.");
      const saved=await pool.query(
        "INSERT INTO social_event_rsvps(event_id,user_id,response) VALUES($1,$2,$3) ON CONFLICT(event_id,user_id) DO UPDATE SET response=EXCLUDED.response,updated_at=NOW() WHERE social_event_rsvps.response IS DISTINCT FROM EXCLUDED.response RETURNING response",
        [req.params.eventId,userId(req),response]
      );
      if(saved.rows.length)await createNotification(visible.rows[0].creator_id,userId(req),"event_rsvp","Event RSVP update",response==="going"?"Someone is going to your event.":response==="interested"?"Someone is interested in your event.":"Someone changed their RSVP.", "event",req.params.eventId);
      return res.json({success:true,eventId:req.params.eventId,response});
    }catch(error){return next(error);}
  });

  router.delete("/posts/:postId", async (req, res, next) => {
    if (!validId(req.params.postId)) return fail(res,400,"Invalid post ID.");
    try {
      const result = await pool.query("DELETE FROM social_posts WHERE id=$1 AND author_id=$2 RETURNING id",[req.params.postId,userId(req)]);
      if (!result.rows.length) return fail(res,404,"Post not found.");
      return res.json({success:true,deletedId:result.rows[0].id});
    } catch (error) { return next(error); }
  });

  router.get("/posts/:postId/comments", async (req,res,next) => {
    if(!validId(req.params.postId))return fail(res,400,"Invalid post ID.");
    const limit=Math.min(50,Math.max(1,Number.parseInt(req.query.limit,10)||20));
    const beforeId=validId(req.query.beforeId)?Number(req.query.beforeId):null;
    try{
      const visible=await pool.query(
        `SELECT p.id FROM social_posts p WHERE p.id=$1 AND
          (p.visibility='public' OR p.author_id=$2 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=p.author_id)))
          AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$2))`,
        [req.params.postId,userId(req)]
      );
      if(!visible.rows.length)return fail(res,404,"Post not found.");
      const result=await pool.query(
        `SELECT c.id,c.post_id,c.author_id,c.body,c.created_at,COALESCE(sp.display_name,u.name) AS author_name
         FROM social_post_comments c JOIN users u ON u.id=c.author_id
         LEFT JOIN social_profiles sp ON sp.user_id=u.id
         WHERE c.post_id=$1 AND ($2::bigint IS NULL OR c.id<$2)
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$4 AND b.blocked_id=c.author_id) OR (b.blocker_id=c.author_id AND b.blocked_id=$4))
         ORDER BY c.id DESC LIMIT $3`,
        [req.params.postId,beforeId,limit,userId(req)]
      );
      return res.json({success:true,comments:result.rows,nextBeforeId:result.rows.length===limit?result.rows[result.rows.length-1].id:null});
    }catch(error){return next(error);}
  });

  router.post("/posts/:postId/comments", async (req, res, next) => {
    if (!validId(req.params.postId)) return fail(res,400,"Invalid post ID.");
    const body = String(req.body?.body || "").trim();
    if (!body || body.length>2000) return fail(res,400,"Comment must contain 1–2000 characters.");
    try {
      const visible = await pool.query(
        `SELECT p.id FROM social_posts p WHERE p.id=$1 AND
         (p.visibility='public' OR p.author_id=$2 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=p.author_id))) AND NOT EXISTS(
           SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$2))`,
        [req.params.postId,userId(req)]
      );
      if (!visible.rows.length) return fail(res,404,"Post not found.");
      const result = await pool.query("INSERT INTO social_post_comments(post_id,author_id,body) VALUES($1,$2,$3) RETURNING id,post_id,author_id,body,created_at",[req.params.postId,userId(req),body]);
      const owner=await pool.query("SELECT author_id FROM social_posts WHERE id=$1",[req.params.postId]);
      if(owner.rows.length)await createNotification(owner.rows[0].author_id,userId(req),"comment","New comment",body,"post",req.params.postId);
      return res.status(201).json({success:true,comment:result.rows[0]});
    } catch (error) { return next(error); }
  });

  router.put("/posts/:postId/reaction", async (req, res, next) => {
    if (!validId(req.params.postId)) return fail(res,400,"Invalid post ID.");
    const reaction = String(req.body?.reaction || "like");
    if (!["like","love","laugh","wow","sad","angry","none"].includes(reaction)) return fail(res,400,"Unsupported reaction.");
    try {
      const visible = await pool.query("SELECT id FROM social_posts p WHERE id=$1 AND (visibility='public' OR author_id=$2 OR (visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=p.author_id))) AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$2))",[req.params.postId,userId(req)]);
      if (!visible.rows.length) return fail(res,404,"Post not found.");
      if (reaction==="none") await pool.query("DELETE FROM social_post_reactions WHERE post_id=$1 AND user_id=$2",[req.params.postId,userId(req)]);
      else {
        await pool.query("INSERT INTO social_post_reactions(post_id,user_id,reaction) VALUES($1,$2,$3) ON CONFLICT(post_id,user_id) DO UPDATE SET reaction=EXCLUDED.reaction,created_at=NOW()",[req.params.postId,userId(req),reaction]);
        const owner=await pool.query("SELECT author_id FROM social_posts WHERE id=$1",[req.params.postId]);
        if(owner.rows.length)await createNotification(owner.rows[0].author_id,userId(req),"reaction","New post reaction","Someone reacted to your post.","post",req.params.postId);
      }
      return res.json({success:true,reaction:reaction==="none"?null:reaction});
    } catch (error) { return next(error); }
  });

  router.post("/friend-requests", async (req, res, next) => {
    const recipientId = Number(req.body?.recipientId);
    if (!validId(recipientId) || recipientId===userId(req)) return fail(res,400,"A valid different recipientId is required.");
    try {
      const recipient = await pool.query("SELECT u.id,COALESCE(ps.allow_friend_requests,'everyone') AS allow_friend_requests FROM users u LEFT JOIN social_privacy_settings ps ON ps.user_id=u.id WHERE u.id=$1",[recipientId]);
      if (!recipient.rows.length) return fail(res,404,"Recipient not found.");
      const policy=recipient.rows[0].allow_friend_requests;
      if(policy==="nobody")return fail(res,403,"This account is not accepting friend requests.");
      if(policy==="friends_of_friends"){
        const mutual=await pool.query("SELECT 1 FROM social_follows a JOIN social_follows b ON b.followed_id=a.followed_id WHERE a.follower_id=$1 AND b.follower_id=$2 AND a.followed_id NOT IN ($1,$2) LIMIT 1",[recipientId,userId(req)]);
        if(!mutual.rows.length)return fail(res,403,"Friend requests are limited to friends of friends.");
      }
      const blocked = await pool.query("SELECT 1 FROM social_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1) LIMIT 1",[userId(req),recipientId]);
      if (blocked.rows.length) return fail(res,403,"Friend request is unavailable.");
      const existing = await pool.query("SELECT id,status FROM social_friend_requests WHERE sender_id=$1 AND recipient_id=$2",[userId(req),recipientId]);
      if (existing.rows.length && existing.rows[0].status==="pending") return fail(res,409,"Friend request already pending.");
      const result = await pool.query(
        `INSERT INTO social_friend_requests(sender_id,recipient_id,status) VALUES($1,$2,'pending')
         ON CONFLICT(sender_id,recipient_id) DO UPDATE SET status='pending',updated_at=NOW()
         RETURNING id,sender_id,recipient_id,status,created_at`,
        [userId(req),recipientId]
      );
      await createNotification(recipientId,userId(req),"friend_request","New friend request","Someone sent you a friend request.","friend_request",result.rows[0].id);
      return res.status(201).json({success:true,request:result.rows[0]});
    } catch (error) { return next(error); }
  });

  router.get("/friend-requests", async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT r.id,r.sender_id,r.recipient_id,r.status,r.created_at,u.name AS sender_name
         FROM social_friend_requests r JOIN users u ON u.id=r.sender_id
         WHERE r.recipient_id=$1 AND r.status='pending' ORDER BY r.created_at DESC LIMIT 100`,
        [userId(req)]
      );
      return res.json({success:true,requests:result.rows});
    } catch (error) { return next(error); }
  });

  router.get("/friend-requests/sent",async(req,res,next)=>{
    try{
      const result=await pool.query(
        `SELECT r.id,r.sender_id,r.recipient_id,r.status,r.created_at,COALESCE(p.display_name,u.name) AS recipient_name
         FROM social_friend_requests r JOIN users u ON u.id=r.recipient_id
         LEFT JOIN social_profiles p ON p.user_id=u.id
         WHERE r.sender_id=$1 AND r.status='pending' ORDER BY r.created_at DESC LIMIT 100`,
        [userId(req)]
      );
      return res.json({success:true,requests:result.rows});
    }catch(error){return next(error);}
  });
  router.delete("/friend-requests/:requestId",async(req,res,next)=>{
    if(!validId(req.params.requestId))return fail(res,400,"Invalid request ID.");
    try{
      const result=await pool.query(
        "UPDATE social_friend_requests SET status='cancelled',updated_at=NOW() WHERE id=$1 AND sender_id=$2 AND status='pending' RETURNING id",
        [req.params.requestId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Pending sent request not found.");
      return res.json({success:true,cancelled:true,requestId:req.params.requestId});
    }catch(error){return next(error);}
  });

  router.post("/friend-requests/:requestId/accept", async (req, res, next) => {
    if (!validId(req.params.requestId)) return fail(res,400,"Invalid request ID.");
    try {
      const result = await pool.query(
        "UPDATE social_friend_requests SET status='accepted',updated_at=NOW() WHERE id=$1 AND recipient_id=$2 AND status='pending' RETURNING id,sender_id,recipient_id,status",
        [req.params.requestId,userId(req)]
      );
      if (!result.rows.length) return fail(res,404,"Pending request not found.");
      const request=result.rows[0];
      await pool.query("INSERT INTO social_follows(follower_id,followed_id) VALUES($1,$2),($2,$1) ON CONFLICT DO NOTHING",[request.sender_id,request.recipient_id]);
      await createNotification(request.sender_id,userId(req),"friend_accepted","Friend request accepted","Your friend request was accepted.","friend_request",request.id);
      return res.json({success:true,request});
    } catch (error) { return next(error); }
  });

  router.get("/friends", async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT u.id, COALESCE(p.display_name,u.name) AS display_name,
                COALESCE(p.bio,'') AS bio, p.avatar_url
         FROM social_follows mine
         JOIN social_follows theirs ON theirs.follower_id=mine.followed_id AND theirs.followed_id=mine.follower_id
         JOIN users u ON u.id=mine.followed_id
         LEFT JOIN social_profiles p ON p.user_id=u.id
         WHERE mine.follower_id=$1
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE
             (b.blocker_id=$1 AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=$1))
         ORDER BY COALESCE(p.display_name,u.name) LIMIT 200`,
        [userId(req)]
      );
      return res.json({success:true,friends:result.rows});
    } catch(error) { return next(error); }
  });

  router.post("/friend-requests/:requestId/decline", async (req, res, next) => {
    if (!validId(req.params.requestId)) return fail(res,400,"Invalid request ID.");
    try {
      const result = await pool.query(
        "UPDATE social_friend_requests SET status='declined',updated_at=NOW() WHERE id=$1 AND recipient_id=$2 AND status='pending' RETURNING id,status",
        [req.params.requestId,userId(req)]
      );
      if (!result.rows.length) return fail(res,404,"Pending request not found.");
      return res.json({success:true,request:result.rows[0]});
    } catch(error) { return next(error); }
  });

  router.delete("/friends/:friendId", async (req, res, next) => {
    if (!validId(req.params.friendId) || Number(req.params.friendId)===userId(req)) return fail(res,400,"A valid friendId is required.");
    try {
      const friendId=Number(req.params.friendId);
      const result=await pool.query(
        "DELETE FROM social_follows WHERE (follower_id=$1 AND followed_id=$2) OR (follower_id=$2 AND followed_id=$1) RETURNING follower_id",
        [userId(req),friendId]
      );
      if (!result.rows.length) return fail(res,404,"Friend relationship not found.");
      await pool.query(
        "UPDATE social_friend_requests SET status='cancelled',updated_at=NOW() WHERE status='accepted' AND ((sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1))",
        [userId(req),friendId]
      );
      return res.json({success:true,friendId});
    } catch(error) { return next(error); }
  });

  router.post("/blocks/:targetId", async (req, res, next) => {
    if (!validId(req.params.targetId) || Number(req.params.targetId)===userId(req)) return fail(res,400,"A valid different target ID is required.");
    try {
      const target=await pool.query("SELECT id FROM users WHERE id=$1",[req.params.targetId]);
      if (!target.rows.length) return fail(res,404,"User not found.");
      await pool.query("INSERT INTO social_blocks(blocker_id,blocked_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[userId(req),req.params.targetId]);
      await pool.query("UPDATE social_friend_requests SET status='cancelled',updated_at=NOW() WHERE status='pending' AND ((sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1))",[userId(req),req.params.targetId]);
      return res.json({success:true,blockedId:Number(req.params.targetId)});
    } catch (error) { return next(error); }
  });

  router.get("/people", async (req,res,next) => {
    const query=String(req.query.q||"").trim().slice(0,80);
    if(query.length<2) return res.json({success:true,people:[]});
    try {
      const result=await pool.query(
        `SELECT u.id,COALESCE(p.display_name,u.name) AS display_name,COALESCE(p.bio,'') AS bio
         FROM users u LEFT JOIN social_profiles p ON p.user_id=u.id LEFT JOIN social_privacy_settings ps ON ps.user_id=u.id
         WHERE u.id<>$1 AND COALESCE(p.visibility,'public')='public'
           AND COALESCE(ps.searchable,TRUE)=TRUE AND COALESCE(ps.profile_visibility,'public')='public'
           AND (COALESCE(p.display_name,u.name) ILIKE $2)
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE
             (b.blocker_id=$1 AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=$1))
         ORDER BY COALESCE(p.display_name,u.name) LIMIT 20`,
        [userId(req), "%" + query + "%"]
      );
      return res.json({success:true,people:result.rows});
    } catch(error){return next(error);}
  });


  // Contact discovery is opt-in and ephemeral: submitted addresses are never stored.
  // Only accounts that explicitly remain searchable and public are returned.
  router.post("/contacts/match", async (req,res,next) => {
    res.setHeader("Cache-Control","no-store");
    if (req.body?.consent !== true) return fail(res,400,"Explicit contact-discovery consent is required.");
    const raw = Array.isArray(req.body?.emails) ? req.body.emails : [];
    if (raw.length > 200) return fail(res,400,"At most 200 email addresses can be matched per request.");
    const emails = [...new Set(raw.map(value => typeof value === "string" ? value.trim().toLowerCase() : "")
      .filter(value => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)))];
    if (!emails.length) return res.json({success:true,matches:[],submittedCount:raw.length,matchedCount:0,retention:"not-stored"});
    try {
      const result = await pool.query(
        `SELECT u.id,COALESCE(p.display_name,u.name) AS display_name
         FROM users u
         LEFT JOIN social_profiles p ON p.user_id=u.id
         LEFT JOIN social_privacy_settings ps ON ps.user_id=u.id
         WHERE u.id<>$1
           AND lower(u.email)=ANY($2::text[])
           AND COALESCE(ps.searchable,TRUE)=TRUE
           AND COALESCE(ps.profile_visibility,'public')='public'
           AND COALESCE(p.visibility,'public')='public'
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE
             (b.blocker_id=$1 AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=$1))
         ORDER BY COALESCE(p.display_name,u.name)
         LIMIT 200`,
        [userId(req),emails]
      );
      res.setHeader("Cache-Control","no-store");
      return res.json({success:true,matches:result.rows,submittedCount:raw.length,matchedCount:result.rows.length,retention:"not-stored"});
    } catch(error) { return next(error); }
  });

  router.get("/events", async (req,res,next) => {
    const conversationId=req.query.conversationId;
    if(!validId(conversationId))return fail(res,400,"A valid conversationId is required.");
    const id=String(conversationId),uid=userId(req);
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[id,uid]);
      if(!member.rows.length)return fail(res,404,"Conversation not found.");
      const existing=conversationEventClients.get(uid)||new Set();
      if(existing.size>=4)return fail(res,429,"Too many live conversation connections.");
      res.status(200);
      res.set({
        "Content-Type":"text/event-stream; charset=utf-8",
        "Cache-Control":"no-cache, no-transform",
        "Connection":"keep-alive",
        "X-Accel-Buffering":"no"
      });
      res.flushHeaders?.();
      const client={conversationId:id,response:res};
      existing.add(client);conversationEventClients.set(uid,existing);
      res.write("event: ready\ndata: "+JSON.stringify({conversationId:id})+"\n\n");
      const heartbeat=setInterval(()=>{if(!res.writableEnded)res.write(": keepalive\n\n");},20000);
      heartbeat.unref?.();
      const cleanup=()=>{
        clearInterval(heartbeat);
        const clients=conversationEventClients.get(uid);
        if(clients){clients.delete(client);if(!clients.size)conversationEventClients.delete(uid);}
      };
      res.on("close",cleanup);
    } catch(error){return next(error);}
  });

  router.get("/conversations", async (req,res,next) => {
    try {
      const result=await pool.query(
        `SELECT c.id,c.title,c.is_group,c.created_by,c.created_at,c.updated_at,mine.role AS my_role,
          prefs.muted_until,(prefs.muted_until>NOW()) AS is_muted,
(SELECT COUNT(*)::int FROM social_conversation_members m WHERE m.conversation_id=c.id) AS member_count,
          (SELECT COUNT(*)::int FROM social_messages unread WHERE unread.conversation_id=c.id AND unread.sender_id<>$1 AND (mine.last_read_at IS NULL OR unread.created_at>mine.last_read_at) AND (unread.expires_at IS NULL OR unread.expires_at>NOW())) AS unread_count,
          (SELECT json_build_object('id',msg.id,'body',msg.body,'sender_id',msg.sender_id,'created_at',msg.created_at)
           FROM social_messages msg WHERE msg.conversation_id=c.id AND (msg.expires_at IS NULL OR msg.expires_at>NOW()) ORDER BY msg.id DESC LIMIT 1) AS last_message
         FROM social_conversations c JOIN social_conversation_members mine ON mine.conversation_id=c.id AND mine.user_id=$1
         LEFT JOIN social_conversation_preferences prefs ON prefs.conversation_id=c.id AND prefs.user_id=$1
         ORDER BY c.updated_at DESC,c.id DESC LIMIT 100`,
        [userId(req)]
      );
      return res.json({success:true,conversations:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/conversations", async (req,res,next) => {
    const ids=Array.isArray(req.body?.participantIds)?[...new Set(req.body.participantIds.map(Number))]:[];
    const title=String(req.body?.title||"").trim().slice(0,100);
    const me=userId(req);
    if(ids.some(id=>!Number.isSafeInteger(id)||id<=0)||ids.includes(me)) return fail(res,400,"participantIds must contain other valid user IDs only.");
    if(ids.length<1||ids.length>49) return fail(res,400,"Choose between 1 and 49 other participants.");
    try {
      const people=await pool.query("SELECT id FROM users WHERE id=ANY($1::int[])",[ids]);
      if(people.rows.length!==ids.length) return fail(res,404,"One or more participants were not found.");
      const blocked=await pool.query("SELECT 1 FROM social_blocks WHERE (blocker_id=$1 AND blocked_id=ANY($2::int[])) OR (blocked_id=$1 AND blocker_id=ANY($2::int[])) LIMIT 1",[me,ids]);
      if(blocked.rows.length) return fail(res,403,"A conversation cannot be created with a blocked user.");
      if(ids.length===1) {
        const existing=await pool.query(
          `SELECT c.id,c.title,c.is_group,c.created_by,c.created_at,c.updated_at,mine.role AS my_role,2 AS member_count
           FROM social_conversations c
           JOIN social_conversation_members mine ON mine.conversation_id=c.id AND mine.user_id=$1
           JOIN social_conversation_members other ON other.conversation_id=c.id AND other.user_id=$2
           WHERE c.is_group=FALSE
             AND (SELECT COUNT(*) FROM social_conversation_members m WHERE m.conversation_id=c.id)=2
           ORDER BY c.updated_at DESC LIMIT 1`,
          [me,ids[0]]
        );
        if(existing.rows.length) return res.json({success:true,conversation:existing.rows[0],existing:true});
      }
      const client=typeof pool.connect==="function"?await pool.connect():null;
      const db=client||pool;
      try {
        if(client) await db.query("BEGIN");
        const created=await db.query("INSERT INTO social_conversations(title,is_group,created_by) VALUES($1,$2,$3) RETURNING id,title,is_group,created_by,created_at,updated_at",[title,ids.length>1,me]);
        const conversation=created.rows[0];
        const members=[me,...ids];
        await db.query("INSERT INTO social_conversation_members(conversation_id,user_id,role) SELECT $1,member_id,CASE WHEN member_id=$3 THEN 'owner' ELSE 'member' END FROM unnest($2::int[]) AS member_id ON CONFLICT DO NOTHING",[conversation.id,members,me]);
        if(client) await db.query("COMMIT");
        return res.status(201).json({success:true,conversation:{...conversation,member_count:members.length,my_role:"owner"}});
      } catch(error){if(client) await db.query("ROLLBACK");throw error;}
      finally {if(client) client.release();}
    } catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/messages/search", async (req,res,next) => {
    if(!validId(req.params.conversationId))return fail(res,400,"Invalid conversation ID.");
    const query=String(req.query.q||"").trim().slice(0,120);
    if(query.length<2)return fail(res,400,"Enter at least two characters to search.");
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length)return fail(res,404,"Conversation not found.");
      const result=await pool.query(
        "SELECT id,conversation_id,sender_id,body,created_at,edited_at,pinned_at,expires_at FROM social_messages WHERE conversation_id=$1 AND (expires_at IS NULL OR expires_at>NOW()) AND strpos(lower(body),lower($2))>0 ORDER BY id DESC LIMIT 50",
        [req.params.conversationId,query]
      );
      return res.json({success:true,query,messages:result.rows});
    } catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/pinned", async (req,res,next) => {
    if(!validId(req.params.conversationId))return fail(res,400,"Invalid conversation ID.");
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length)return fail(res,404,"Conversation not found.");
      const result=await pool.query("SELECT id,sender_id,body,pinned_at,pinned_by,expires_at FROM social_messages WHERE conversation_id=$1 AND pinned_at IS NOT NULL AND (expires_at IS NULL OR expires_at>NOW()) ORDER BY pinned_at DESC LIMIT 20",[req.params.conversationId]);
      return res.json({success:true,messages:result.rows});
    } catch(error){return next(error);}
  });

  router.patch("/conversations/:conversationId/messages/:messageId/pin", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.params.messageId))return fail(res,400,"Invalid conversation or message ID.");
    if(typeof req.body?.pinned!=="boolean")return fail(res,400,"pinned must be a boolean.");
    try {
      const result=await pool.query(
        "UPDATE social_messages msg SET pinned_at=CASE WHEN $4 THEN NOW() ELSE NULL END,pinned_by=CASE WHEN $4 THEN $2 ELSE NULL END WHERE msg.id=$3 AND msg.conversation_id=$1 AND (msg.expires_at IS NULL OR msg.expires_at>NOW()) AND EXISTS(SELECT 1 FROM social_conversation_members m JOIN social_conversations c ON c.id=m.conversation_id WHERE m.conversation_id=$1 AND m.user_id=$2 AND (c.is_group=FALSE OR m.role IN ('owner','admin'))) RETURNING msg.id,msg.pinned_at,msg.pinned_by",
        [req.params.conversationId,userId(req),req.params.messageId,req.body.pinned]
      );
      if(!result.rows.length)return fail(res,404,"Message not found or you do not have permission to pin it.");
      return res.json({success:true,message:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/preferences", async (req,res,next) => {
    if(!validId(req.params.conversationId))return fail(res,400,"Invalid conversation ID.");
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length)return fail(res,404,"Conversation not found.");
      const result=await pool.query("SELECT muted_until,(muted_until>NOW()) AS is_muted,disappearing_seconds FROM social_conversation_preferences WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      return res.json({success:true,mutedUntil:result.rows[0]?.muted_until||null,isMuted:result.rows[0]?.is_muted===true,disappearingSeconds:Number(result.rows[0]?.disappearing_seconds)||0});
    } catch(error){return next(error);}
  });

  router.put("/conversations/:conversationId/preferences", async (req,res,next) => {
    if(!validId(req.params.conversationId))return fail(res,400,"Invalid conversation ID.");
    const hasMutedUntil=Object.prototype.hasOwnProperty.call(req.body||{},"mutedUntil");
    const raw=req.body?.mutedUntil;
    let mutedUntil=null;
    if(raw!==null&&raw!==undefined){const parsed=Date.parse(raw);if(!Number.isFinite(parsed)||parsed<=Date.now()||parsed>Date.now()+365*24*60*60*1000)return fail(res,400,"mutedUntil must be a future date within one year or null.");mutedUntil=new Date(parsed).toISOString();}
    const rawDisappearing=req.body?.disappearingSeconds;
    const disappearingSeconds=rawDisappearing===undefined?null:Number(rawDisappearing);
    if(rawDisappearing!==undefined&&![0,60,300,3600,86400,604800].includes(disappearingSeconds))return fail(res,400,"disappearingSeconds must be one of 0, 60, 300, 3600, 86400 or 604800.");
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length)return fail(res,404,"Conversation not found.");
      const result=await pool.query("INSERT INTO social_conversation_preferences(conversation_id,user_id,muted_until,disappearing_seconds) VALUES($1,$2,$3,COALESCE($4,0)) ON CONFLICT(conversation_id,user_id) DO UPDATE SET muted_until=CASE WHEN $5 THEN EXCLUDED.muted_until ELSE social_conversation_preferences.muted_until END,disappearing_seconds=COALESCE($4,social_conversation_preferences.disappearing_seconds),updated_at=NOW() RETURNING muted_until,(muted_until>NOW()) AS is_muted,disappearing_seconds",[req.params.conversationId,userId(req),mutedUntil,disappearingSeconds,hasMutedUntil]);
      return res.json({success:true,mutedUntil:result.rows[0].muted_until,isMuted:result.rows[0].is_muted===true,disappearingSeconds:Number(result.rows[0].disappearing_seconds)||0});
    } catch(error){return next(error);}
  });


  // Group polls are separate from feed polls and are visible only to conversation members.
  router.post("/conversations/:conversationId/polls", async (req,res,next) => {
    const conversationId=req.params.conversationId, actor=userId(req);
    const question=String(req.body?.question||"").trim();
    const options=Array.isArray(req.body?.options)?req.body.options.map(value=>String(value||"").trim()):[];
    const multipleChoice=req.body?.multipleChoice===true;
    if(!validId(conversationId))return fail(res,400,"Invalid conversation ID.");
    if(question.length<3||question.length>300)return fail(res,400,"Poll question must contain 3–300 characters.");
    if(options.length<2||options.length>10||options.some(value=>!value||value.length>80))return fail(res,400,"A poll needs 2–10 options, each 1–80 characters.");
    if(new Set(options.map(value=>value.toLocaleLowerCase())).size!==options.length)return fail(res,400,"Poll options must be unique.");
    try{
      const access=await pool.query("SELECT c.is_group FROM social_conversations c JOIN social_conversation_members m ON m.conversation_id=c.id WHERE c.id=$1 AND m.user_id=$2",[conversationId,actor]);
      if(!access.rows.length)return fail(res,404,"Conversation not found.");
      if(access.rows[0].is_group!==true)return fail(res,400,"Polls can only be created in group conversations.");
      const result=await pool.query(
        `WITH created AS (
           INSERT INTO social_chat_polls(conversation_id,created_by,question,multiple_choice)
           VALUES($1,$2,$3,$4) RETURNING id,conversation_id,created_by,question,multiple_choice,is_closed,created_at
         ), added AS (
           INSERT INTO social_chat_poll_options(poll_id,label,position)
           SELECT created.id,item.label,item.position
           FROM created CROSS JOIN LATERAL jsonb_to_recordset($5::jsonb) AS item(label text,position integer)
           RETURNING id,poll_id,label,position
         )
         SELECT created.*,COALESCE(jsonb_agg(jsonb_build_object('id',added.id,'label',added.label,'position',added.position) ORDER BY added.position),'[]'::jsonb) AS options
         FROM created LEFT JOIN added ON added.poll_id=created.id GROUP BY created.id`,
        [conversationId,actor,question,multipleChoice,JSON.stringify(options.map((label,position)=>({label,position})))]
      );
      const poll=result.rows[0];
      publishConversationEvent(conversationId,"poll.created",{pollId:String(poll.id)});
      return res.status(201).json({success:true,poll});
    }catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/polls", async (req,res,next) => {
    const conversationId=req.params.conversationId,actor=userId(req);
    if(!validId(conversationId))return fail(res,400,"Invalid conversation ID.");
    const limit=Math.min(50,Math.max(1,Number.parseInt(req.query.limit,10)||30));
    try{
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[conversationId,actor]);
      if(!member.rows.length)return fail(res,404,"Conversation not found.");
      const result=await pool.query(
        `SELECT p.id,p.conversation_id,p.created_by,p.question,p.multiple_choice,p.is_closed,p.created_at,p.closed_at,
          COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'label',o.label,'position',o.position,'votes',COALESCE(vote_counts.votes,0),'my_vote',mine.user_id IS NOT NULL) ORDER BY o.position) FILTER(WHERE o.id IS NOT NULL),'[]'::jsonb) AS options,
          COALESCE((SELECT COUNT(DISTINCT v.user_id)::int FROM social_chat_poll_votes v WHERE v.poll_id=p.id),0) AS voter_count
         FROM social_chat_polls p
         LEFT JOIN social_chat_poll_options o ON o.poll_id=p.id
         LEFT JOIN (SELECT poll_id,option_id,COUNT(*)::int AS votes FROM social_chat_poll_votes GROUP BY poll_id,option_id) vote_counts ON vote_counts.poll_id=p.id AND vote_counts.option_id=o.id
         LEFT JOIN social_chat_poll_votes mine ON mine.poll_id=p.id AND mine.option_id=o.id AND mine.user_id=$2
         WHERE p.conversation_id=$1 GROUP BY p.id ORDER BY p.id DESC LIMIT $3`,
        [conversationId,actor,limit]
      );
      return res.json({success:true,polls:result.rows});
    }catch(error){return next(error);}
  });

  router.put("/polls/:pollId/vote", async (req,res,next) => {
    const pollId=req.params.pollId,actor=userId(req),raw=req.body?.optionIds;
    if(!validId(pollId))return fail(res,400,"Invalid poll ID.");
    if(!Array.isArray(raw)||raw.length<1||raw.length>10||raw.some(id=>!validId(id)))return fail(res,400,"Choose one or more valid poll options.");
    const optionIds=[...new Set(raw.map(Number))];
    if(optionIds.length!==raw.length)return fail(res,400,"Duplicate poll options are not allowed.");
    try{
      const result=await pool.query(
        `WITH target AS (
           SELECT p.id,p.conversation_id,p.multiple_choice,p.is_closed
           FROM social_chat_polls p JOIN social_conversation_members m ON m.conversation_id=p.conversation_id
           WHERE p.id=$1 AND m.user_id=$2 FOR UPDATE OF p
         ), valid_options AS (
           SELECT COUNT(*)::int AS count FROM social_chat_poll_options o JOIN target t ON t.id=o.poll_id WHERE o.id=ANY($3::bigint[])
         ), eligible AS (
           SELECT t.* FROM target t,valid_options v WHERE t.is_closed=FALSE AND v.count=cardinality($3::bigint[]) AND (t.multiple_choice OR cardinality($3::bigint[])=1)
         ), removed AS (
           DELETE FROM social_chat_poll_votes v USING eligible e WHERE v.poll_id=e.id AND v.user_id=$2 RETURNING v.poll_id
         ), saved AS (
           INSERT INTO social_chat_poll_votes(poll_id,option_id,user_id)
           SELECT e.id,option_id,$2 FROM eligible e CROSS JOIN unnest($3::bigint[]) option_id RETURNING poll_id
         )
         SELECT (SELECT COUNT(*) FROM target)::int AS visible,(SELECT COUNT(*) FROM eligible)::int AS eligible,(SELECT COUNT(*) FROM saved)::int AS saved`,
        [pollId,actor,optionIds]
      );
      const row=result.rows[0]||{};
      if(!row.visible)return fail(res,404,"Poll not found.");
      if(!row.eligible)return fail(res,409,"Poll is closed or the selected options are invalid.");
      const poll=await pool.query("SELECT conversation_id FROM social_chat_polls WHERE id=$1",[pollId]);
      if(poll.rows[0])publishConversationEvent(poll.rows[0].conversation_id,"poll.updated",{pollId:String(pollId)});
      return res.json({success:true,saved:Number(row.saved)||0});
    }catch(error){return next(error);}
  });

  router.post("/polls/:pollId/close", async (req,res,next) => {
    const pollId=req.params.pollId,actor=userId(req);
    if(!validId(pollId))return fail(res,400,"Invalid poll ID.");
    try{
      const result=await pool.query(
        `UPDATE social_chat_polls p SET is_closed=TRUE,closed_at=COALESCE(closed_at,NOW())
         WHERE p.id=$1 AND p.is_closed=FALSE AND (p.created_by=$2 OR EXISTS(
           SELECT 1 FROM social_conversation_members m WHERE m.conversation_id=p.conversation_id AND m.user_id=$2 AND m.role IN ('owner','admin')
         )) AND EXISTS(SELECT 1 FROM social_conversation_members mine WHERE mine.conversation_id=p.conversation_id AND mine.user_id=$2)
         RETURNING p.id,p.conversation_id,p.closed_at`,
        [pollId,actor]
      );
      if(!result.rows.length)return fail(res,404,"Poll not found or you do not have permission to close it.");
      publishConversationEvent(result.rows[0].conversation_id,"poll.updated",{pollId:String(pollId),closed:true});
      return res.json({success:true,poll:result.rows[0]});
    }catch(error){return next(error);}
  });

  // Incremental catch-up endpoint for clients reconnecting after being offline.
  // Unlike opening the latest history page, sync does not advance read receipts.
  router.get("/conversations/:conversationId/messages/sync", async (req,res,next) => {
    if(!validId(req.params.conversationId))return fail(res,400,"Invalid conversation ID.");
    const afterId=req.query.afterId==null?0:Number(req.query.afterId);
    if(!Number.isSafeInteger(afterId)||afterId<0)return fail(res,400,"afterId must be a non-negative message ID.");
    const limit=Math.min(100,Math.max(1,Number.parseInt(req.query.limit,10)||50));
    res.setHeader("Cache-Control","private, no-store");
    try{
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length)return fail(res,404,"Conversation not found.");
      const result=await pool.query(
        `SELECT id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,forwarded_from_message_id,media,pinned_at,pinned_by,expires_at
         FROM social_messages
         WHERE conversation_id=$1 AND id>$2 AND (expires_at IS NULL OR expires_at>NOW())
           AND NOT EXISTS(SELECT 1 FROM social_message_hidden_for h WHERE h.message_id=social_messages.id AND h.user_id=$3)
         ORDER BY id ASC LIMIT $4`,
        [req.params.conversationId,afterId,userId(req),limit+1]
      );
      const hasMore=result.rows.length>limit;
      const messages=hasMore?result.rows.slice(0,limit):result.rows;
      if(messages.length){
        const deliveries=await pool.query(
          `INSERT INTO social_message_deliveries(message_id,user_id)
           SELECT id,$2 FROM unnest($1::bigint[]) AS ids(id)
           WHERE EXISTS(SELECT 1 FROM social_messages m WHERE m.id=ids.id AND m.sender_id<>$2)
           ON CONFLICT(message_id,user_id) DO NOTHING RETURNING message_id`,
          [messages.map(row=>row.id),userId(req)]
        );
        if(deliveries.rows.length)publishConversationEvent(req.params.conversationId,"message.delivered",{userId:userId(req),messageIds:deliveries.rows.map(row=>String(row.message_id))});
      }
      const nextAfterId=messages.length?String(messages[messages.length-1].id):String(afterId);
      return res.json({success:true,messages,hasMore,nextAfterId});
    }catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/messages", async (req,res,next) => {
    if(!validId(req.params.conversationId)) return fail(res,400,"Invalid conversation ID.");
    const limit=Math.min(100,Math.max(1,Number.parseInt(req.query.limit,10)||50));
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length) return fail(res,404,"Conversation not found.");
      const beforeId=validId(req.query.beforeId)?Number(req.query.beforeId):null;
      const deliveries=await pool.query(
        `INSERT INTO social_message_deliveries(message_id,user_id)
         SELECT incoming.id,$4 FROM (
           SELECT id FROM social_messages WHERE conversation_id=$1 AND sender_id<>$4
             AND ($2::bigint IS NULL OR id<$2) AND (expires_at IS NULL OR expires_at>NOW())
             AND NOT EXISTS (SELECT 1 FROM social_message_hidden_for h WHERE h.message_id=social_messages.id AND h.user_id=$4)
           ORDER BY id DESC LIMIT $3
         ) incoming
         ON CONFLICT(message_id,user_id) DO NOTHING
         RETURNING message_id`,
        [req.params.conversationId,beforeId,limit,userId(req)]
      );
      if(deliveries.rows.length){
        publishConversationEvent(req.params.conversationId,"message.delivered",{
          userId:userId(req),messageIds:deliveries.rows.map(row=>String(row.message_id))
        });
      }
      const result=await pool.query(
        `SELECT recent.id,recent.conversation_id,recent.sender_id,recent.body,recent.created_at,recent.edited_at,recent.reply_to_message_id,recent.forwarded_from_message_id,recent.media,recent.pinned_at,recent.pinned_by,recent.expires_at,
                (SELECT COUNT(*)::int FROM social_message_deliveries d WHERE d.message_id=recent.id) AS delivered_count,
                (SELECT GREATEST(COUNT(*)::int-1,0) FROM social_conversation_members cm WHERE cm.conversation_id=recent.conversation_id) AS recipient_count,
                COALESCE((SELECT json_agg(json_build_object('reaction',r.reaction,'count',r.reaction_count) ORDER BY r.reaction) FROM
                  (SELECT reaction,COUNT(*)::int AS reaction_count FROM social_message_reactions WHERE message_id=recent.id GROUP BY reaction) r),'[]'::json) AS reactions,
                (SELECT mr.reaction FROM social_message_reactions mr WHERE mr.message_id=recent.id AND mr.user_id=$4) AS my_reaction
         FROM (
           SELECT id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,forwarded_from_message_id,media,pinned_at,pinned_by,expires_at FROM social_messages
           WHERE conversation_id=$1 AND ($2::bigint IS NULL OR id<$2) AND (expires_at IS NULL OR expires_at>NOW())
             AND NOT EXISTS (SELECT 1 FROM social_message_hidden_for hidden WHERE hidden.message_id=social_messages.id AND hidden.user_id=$4)
           ORDER BY id DESC LIMIT $3
         ) recent ORDER BY recent.id ASC`,
        [req.params.conversationId,beforeId,limit,userId(req)]
      );
      // Loading an older history page is not evidence that the newest messages were read.
      // Only the current/latest page advances the member read cursor.
      if(!beforeId){
        const read=await pool.query("UPDATE social_conversation_members SET last_read_at=NOW() WHERE conversation_id=$1 AND user_id=$2 RETURNING last_read_at,COALESCE((SELECT read_receipts_enabled FROM social_privacy_settings WHERE user_id=$2),TRUE) AS read_receipts_enabled",[req.params.conversationId,userId(req)]);
        // Always advance this member's private unread cursor; only broadcast a receipt when permitted.
        if(read.rows.length&&read.rows[0].read_receipts_enabled)publishConversationEvent(req.params.conversationId,"conversation.read",{userId:userId(req),lastReadAt:read.rows[0].last_read_at});
      }
      return res.json({success:true,messages:result.rows});
    } catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/messages/:messageId/thread", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.params.messageId))return fail(res,400,"Valid conversation and message IDs are required.");
    try{
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length)return fail(res,404,"Conversation not found.");
      const root=await pool.query(
        "SELECT id,conversation_id,sender_id,body,created_at,edited_at,media FROM social_messages WHERE id=$1 AND conversation_id=$2 AND (expires_at IS NULL OR expires_at>NOW()) AND NOT EXISTS(SELECT 1 FROM social_message_hidden_for h WHERE h.message_id=social_messages.id AND h.user_id=$3)",
        [req.params.messageId,req.params.conversationId,userId(req)]
      );
      if(!root.rows.length)return fail(res,404,"Thread message not found.");
      const replies=await pool.query(
        "SELECT id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,media FROM social_messages WHERE conversation_id=$1 AND reply_to_message_id=$2 AND (expires_at IS NULL OR expires_at>NOW()) AND NOT EXISTS(SELECT 1 FROM social_message_hidden_for h WHERE h.message_id=social_messages.id AND h.user_id=$3) ORDER BY id ASC LIMIT 100",
        [req.params.conversationId,req.params.messageId,userId(req)]
      );
      return res.json({success:true,root:root.rows[0],replies:replies.rows,reply_count:replies.rows.length});
    }catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/read-receipts", async (req,res,next) => {
    if(!validId(req.params.conversationId)) return fail(res,400,"Invalid conversation ID.");
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length) return fail(res,404,"Conversation not found.");
      const result=await pool.query(
        `SELECT m.user_id,m.last_read_at,
          (SELECT MAX(msg.id) FROM social_messages msg
           WHERE msg.conversation_id=m.conversation_id AND msg.sender_id<>m.user_id
             AND m.last_read_at IS NOT NULL AND msg.created_at<=m.last_read_at) AS last_read_message_id
         FROM social_conversation_members m
         WHERE m.conversation_id=$1 AND m.user_id<>$2
           AND COALESCE((SELECT read_receipts_enabled FROM social_privacy_settings ps WHERE ps.user_id=m.user_id),TRUE)=TRUE
         ORDER BY m.user_id`,
        [req.params.conversationId,userId(req)]
      );
      return res.json({success:true,receipts:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/conversations/:conversationId/messages", async (req,res,next) => {
    if(!validId(req.params.conversationId)) return fail(res,400,"Invalid conversation ID.");
    res.setHeader("Cache-Control","private, no-store");
    const body=String(req.body?.body||"").trim();
    const replyToMessageId=req.body?.replyToMessageId==null?null:req.body.replyToMessageId;
    const clientMessageId=req.body?.clientMessageId==null?null:String(req.body.clientMessageId).trim();
    if(clientMessageId!==null&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientMessageId)) return fail(res,400,"clientMessageId must be a valid UUID.");
    const rawMediaIds=req.body?.mediaAssetIds==null?[]:req.body.mediaAssetIds;
    if(!Array.isArray(rawMediaIds)||rawMediaIds.length>5||rawMediaIds.some(id=>!validId(id))) return fail(res,400,"Attach up to five valid uploaded media assets.");
    const mediaIds=[...new Set(rawMediaIds.map(Number))];
    if(mediaIds.length!==rawMediaIds.length) return fail(res,400,"Duplicate media attachments are not allowed.");
    if(!body||body.length>5000) return fail(res,400,"Message must contain 1–5000 characters.");
    if(replyToMessageId!==null&&!validId(replyToMessageId)) return fail(res,400,"Invalid reply target.");
    try {
      // Atomic per-account limit: at most 30 messages per rolling minute.
      // This is a server-side abuse guard, not a replacement for edge rate limiting.
      const quota=await pool.query(
        `INSERT INTO social_action_limits(user_id,action,window_started_at,action_count)
         VALUES($1,'chat_message',NOW(),1)
         ON CONFLICT(user_id,action) DO UPDATE SET
           window_started_at=CASE WHEN social_action_limits.window_started_at<=NOW()-INTERVAL '1 minute' THEN NOW() ELSE social_action_limits.window_started_at END,
           action_count=CASE WHEN social_action_limits.window_started_at<=NOW()-INTERVAL '1 minute' THEN 1 ELSE social_action_limits.action_count+1 END
         WHERE social_action_limits.window_started_at<=NOW()-INTERVAL '1 minute' OR social_action_limits.action_count<30
         RETURNING action_count`,
        [userId(req)]
      );
      if(!quota.rows.length) return res.set("Retry-After","60").status(429).json({success:false,code:"CHAT_RATE_LIMITED",error:"Too many messages. Please wait before sending another."});
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length) return fail(res,404,"Conversation not found.");
      const blocked=await pool.query(
        `SELECT 1 FROM social_blocks b JOIN social_conversation_members other
         ON ((b.blocker_id=$2 AND b.blocked_id=other.user_id) OR (b.blocked_id=$2 AND b.blocker_id=other.user_id))
         WHERE other.conversation_id=$1 AND other.user_id<>$2 LIMIT 1`,
        [req.params.conversationId,userId(req)]
      );
      if(blocked.rows.length) return fail(res,403,"Messaging is unavailable because a participant is blocked.");
      const client=typeof pool.connect==="function"?await pool.connect():null;
      const db=client||pool;
      try {
        if(client) await db.query("BEGIN");
        if(replyToMessageId!==null){
          const target=await db.query("SELECT id FROM social_messages WHERE id=$1 AND conversation_id=$2",[replyToMessageId,req.params.conversationId]);
          if(!target.rows.length){if(client)await db.query("ROLLBACK");return fail(res,404,"Reply target not found in this conversation.");}
        }
        const timer=await db.query("SELECT disappearing_seconds FROM social_conversation_preferences WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
        const disappearingSeconds=Number(timer.rows[0]?.disappearing_seconds)||0;
        let media=[];
        if(mediaIds.length){
          const assets=await db.query(
            "SELECT id,file_name,mime_type,byte_size FROM social_media_assets WHERE owner_id=$1 AND id=ANY($2::bigint[])",
            [userId(req),mediaIds]
          );
          if(assets.rows.length!==mediaIds.length){if(client)await db.query("ROLLBACK");return fail(res,404,"One or more attachments were not found in your uploads.");}
          media=assets.rows.map(asset=>({mediaId:String(asset.id),fileName:asset.file_name,mimeType:asset.mime_type,size:asset.byte_size,url:"/api/social/messages/media/"+asset.id+"/content"}));
        }
        let inserted;
        if(clientMessageId){
          inserted=await db.query(
            `INSERT INTO social_messages(conversation_id,sender_id,body,reply_to_message_id,media,expires_at,client_message_id)
             VALUES($1,$2,$3,$4,$5::jsonb,CASE WHEN $6::int>0 THEN NOW()+($6::int*INTERVAL '1 second') ELSE NULL END,$7)
             ON CONFLICT(sender_id,client_message_id) WHERE client_message_id IS NOT NULL DO NOTHING
             RETURNING id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,media,expires_at,client_message_id`,
            [req.params.conversationId,userId(req),body,replyToMessageId,JSON.stringify(media),disappearingSeconds,clientMessageId]
          );
          if(!inserted.rows.length){
            const existing=await db.query(
              "SELECT id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,media,expires_at,client_message_id FROM social_messages WHERE sender_id=$1 AND client_message_id=$2",
              [userId(req),clientMessageId]
            );
            if(!existing.rows.length)throw new Error("Idempotent message conflict could not be resolved.");
            const prior=existing.rows[0];
            if(String(prior.conversation_id)!==String(req.params.conversationId)||prior.body!==body){
              if(client)await db.query("ROLLBACK");
              return res.status(409).json({success:false,code:"IDEMPOTENCY_KEY_REUSED",error:"This clientMessageId was already used for a different message."});
            }
            if(client)await db.query("COMMIT");
            return res.status(200).json({success:true,duplicate:true,message:prior});
          }
        }else{
          inserted=await db.query("INSERT INTO social_messages(conversation_id,sender_id,body,reply_to_message_id,media,expires_at) VALUES($1,$2,$3,$4,$5::jsonb,CASE WHEN $6::int>0 THEN NOW()+($6::int*INTERVAL '1 second') ELSE NULL END) RETURNING id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,media,expires_at",[req.params.conversationId,userId(req),body,replyToMessageId,JSON.stringify(media),disappearingSeconds]);
        }
        await db.query("UPDATE social_conversations SET updated_at=NOW() WHERE id=$1",[req.params.conversationId]);
        await db.query("UPDATE social_conversation_members SET last_read_at=NOW() WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
        if(client) await db.query("COMMIT");
        publishConversationEvent(req.params.conversationId,"message.created",{message:inserted.rows[0]});
        const recipients=await pool.query("SELECT user_id FROM social_conversation_members WHERE conversation_id=$1 AND user_id<>$2",[req.params.conversationId,userId(req)]);
        for(const recipient of recipients.rows)await createNotification(recipient.user_id,userId(req),"message","New message",body.slice(0,180),"conversation",inserted.rows[0].id,req.params.conversationId);
        return res.status(201).json({success:true,message:inserted.rows[0]});
      } catch(error){if(client) await db.query("ROLLBACK");throw error;}
      finally {if(client) client.release();}
    } catch(error){return next(error);}
  });

  router.post("/conversations/:conversationId/messages/:messageId/forward", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.params.messageId)) return fail(res,400,"Invalid conversation or message ID.");
    const sourceConversationId=req.body?.sourceConversationId;
    if(!validId(sourceConversationId)) return fail(res,400,"A valid source conversation ID is required.");
    if(String(sourceConversationId)===String(req.params.conversationId)) return fail(res,400,"Choose a different destination conversation.");
    try {
      const membership=await pool.query(
        "SELECT conversation_id FROM social_conversation_members WHERE user_id=$1 AND conversation_id=ANY($2::bigint[])",
        [userId(req),[sourceConversationId,req.params.conversationId]]
      );
      const ids=new Set(membership.rows.map(row=>String(row.conversation_id)));
      if(!ids.has(String(sourceConversationId))||!ids.has(String(req.params.conversationId))) return fail(res,404,"Source or destination conversation not found.");
      const blocked=await pool.query(
        `SELECT 1 FROM social_blocks b JOIN social_conversation_members other
         ON ((b.blocker_id=$2 AND b.blocked_id=other.user_id) OR (b.blocked_id=$2 AND b.blocker_id=other.user_id))
         WHERE other.conversation_id=$1 AND other.user_id<>$2 LIMIT 1`,
        [req.params.conversationId,userId(req)]
      );
      if(blocked.rows.length) return fail(res,403,"Forwarding is unavailable because a destination participant is blocked.");
      const source=await pool.query(
        "SELECT id,body FROM social_messages WHERE id=$1 AND conversation_id=$2 AND body<>'This message was deleted' AND (expires_at IS NULL OR expires_at>NOW()) AND NOT EXISTS (SELECT 1 FROM social_message_hidden_for h WHERE h.message_id=social_messages.id AND h.user_id=$3)",
        [req.params.messageId,sourceConversationId,userId(req)]
      );
      if(!source.rows.length) return fail(res,404,"Source message not found.");
      const forwarded=await pool.query(
        `INSERT INTO social_messages(conversation_id,sender_id,body,forwarded_from_message_id,expires_at)
         VALUES($1,$2,$3,$4,CASE WHEN COALESCE((SELECT disappearing_seconds FROM social_conversation_preferences WHERE conversation_id=$1 AND user_id=$2),0)>0
           THEN NOW()+(COALESCE((SELECT disappearing_seconds FROM social_conversation_preferences WHERE conversation_id=$1 AND user_id=$2),0)*INTERVAL '1 second') ELSE NULL END)
         RETURNING id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,forwarded_from_message_id,media,expires_at`,
        [req.params.conversationId,userId(req),source.rows[0].body,source.rows[0].id]
      );
      await pool.query("UPDATE social_conversations SET updated_at=NOW() WHERE id=$1",[req.params.conversationId]);
      publishConversationEvent(req.params.conversationId,"message.created",{message:forwarded.rows[0],forwarded:true});
      return res.status(201).json({success:true,message:forwarded.rows[0]});
    } catch(error){return next(error);}
  });

  router.delete("/conversations/:conversationId/messages/:messageId", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.params.messageId)) return fail(res,400,"Invalid conversation or message ID.");
    const scope=String(req.body?.scope||"for_me");
    if(!["for_me","everyone"].includes(scope)) return fail(res,400,"Deletion scope must be for_me or everyone.");
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length) return fail(res,404,"Conversation not found.");
      if(scope==="for_me"){
        const hidden=await pool.query(
          "INSERT INTO social_message_hidden_for(message_id,user_id) SELECT id,$3 FROM social_messages WHERE id=$1 AND conversation_id=$2 ON CONFLICT(message_id,user_id) DO NOTHING RETURNING message_id",
          [req.params.messageId,req.params.conversationId,userId(req)]
        );
        if(!hidden.rows.length) {
          const exists=await pool.query("SELECT 1 FROM social_messages WHERE id=$1 AND conversation_id=$2",[req.params.messageId,req.params.conversationId]);
          if(!exists.rows.length) return fail(res,404,"Message not found.");
        }
        return res.json({success:true,scope:"for_me",messageId:String(req.params.messageId)});
      }
      const deleted=await pool.query(
        "UPDATE social_messages SET body='This message was deleted',media='[]'::jsonb,edited_at=NOW() WHERE id=$1 AND conversation_id=$2 AND sender_id=$3 AND body<>'This message was deleted' AND (expires_at IS NULL OR expires_at>NOW()) RETURNING id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,media",
        [req.params.messageId,req.params.conversationId,userId(req)]
      );
      if(!deleted.rows.length) return fail(res,404,"Your message was not found or was already deleted.");
      publishConversationEvent(req.params.conversationId,"message.updated",{message:deleted.rows[0],deleted:true});
      return res.json({success:true,scope:"everyone",message:deleted.rows[0]});
    } catch(error){return next(error);}
  });

  router.patch("/conversations/:conversationId/messages/:messageId", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.params.messageId)) return fail(res,400,"Invalid conversation or message ID.");
    const body=String(req.body?.body||"").trim();
    if(!body||body.length>5000) return fail(res,400,"Message must contain 1–5000 characters.");
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length) return fail(res,404,"Conversation not found.");
      const updated=await pool.query(
        "UPDATE social_messages SET body=$3,edited_at=NOW() WHERE id=$1 AND conversation_id=$2 AND sender_id=$4 AND (expires_at IS NULL OR expires_at>NOW()) RETURNING id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,expires_at",
        [req.params.messageId,req.params.conversationId,body,userId(req)]
      );
      if(!updated.rows.length) return fail(res,404,"Your message was not found.");
      publishConversationEvent(req.params.conversationId,"message.updated",{message:updated.rows[0]});
      return res.json({success:true,message:updated.rows[0]});
    } catch(error){return next(error);}
  });

  router.put("/conversations/:conversationId/messages/:messageId/reaction", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.params.messageId)) return fail(res,400,"Invalid conversation or message ID.");
    const reaction=String(req.body?.reaction||"");
    if(!["like","love","laugh","wow","sad","angry","none"].includes(reaction)) return fail(res,400,"Unsupported reaction.");
    try {
      const member=await pool.query(
        "SELECT 1 FROM social_conversation_members mine JOIN social_messages msg ON msg.conversation_id=mine.conversation_id WHERE mine.conversation_id=$1 AND mine.user_id=$2 AND msg.id=$3 AND (msg.expires_at IS NULL OR msg.expires_at>NOW())",
        [req.params.conversationId,userId(req),req.params.messageId]
      );
      if(!member.rows.length) return fail(res,404,"Message not found.");
      if(reaction==="none") await pool.query("DELETE FROM social_message_reactions WHERE message_id=$1 AND user_id=$2",[req.params.messageId,userId(req)]);
      else await pool.query(
        "INSERT INTO social_message_reactions(message_id,user_id,reaction) VALUES($1,$2,$3) ON CONFLICT(message_id,user_id) DO UPDATE SET reaction=EXCLUDED.reaction,created_at=NOW()",
        [req.params.messageId,userId(req),reaction]
      );
      publishConversationEvent(req.params.conversationId,"message.reaction_updated",{messageId:req.params.messageId,userId:userId(req),reaction:reaction==="none"?null:reaction});
      return res.json({success:true,reaction:reaction==="none"?null:reaction});
    } catch(error){return next(error);}
  });

  const privacyDefaults = {profile_visibility:"public",online_status_visibility:"friends",read_receipts_enabled:true,story_default_audience:"friends",allow_friend_requests:"everyone",searchable:true};
  router.get("/settings/privacy",async(req,res,next)=>{
    try{
      const q=await pool.query("SELECT profile_visibility,online_status_visibility,read_receipts_enabled,story_default_audience,allow_friend_requests,searchable FROM social_privacy_settings WHERE user_id=$1",[userId(req)]);
      return res.json({success:true,privacy:{...privacyDefaults,...(q.rows[0]||{})}});
    }catch(error){return next(error);}
  });
  router.put("/settings/privacy",async(req,res,next)=>{
    const body=req.body||{},allowed={
      profile_visibility:["public","friends","private"],
      online_status_visibility:["everyone","friends","nobody"],
      story_default_audience:["public","friends","private"],
      allow_friend_requests:["everyone","friends_of_friends","nobody"]
    };
    const update={};
    for(const [key,values] of Object.entries(allowed)){
      if(body[key]!==undefined){if(!values.includes(body[key]))return fail(res,400,"Invalid "+key+".");update[key]=body[key];}
    }
    for(const key of ["read_receipts_enabled","searchable"]){
      if(body[key]!==undefined){if(typeof body[key]!=="boolean")return fail(res,400,"Invalid "+key+".");update[key]=body[key];}
    }
    if(!Object.keys(update).length)return fail(res,400,"Provide at least one supported privacy setting.");
    const keys=Object.keys(update),values=keys.map(key=>update[key]);
    const columns=keys.map((key,index)=>key+"=$"+(index+2)).join(",");
    try{
      const q=await pool.query(
        "INSERT INTO social_privacy_settings(user_id,"+keys.join(",")+") VALUES($1,"+values.map((_,i)=>"$"+(i+2)).join(",")+") ON CONFLICT(user_id) DO UPDATE SET "+columns+",updated_at=NOW() RETURNING profile_visibility,online_status_visibility,read_receipts_enabled,story_default_audience,allow_friend_requests,searchable",
        [userId(req),...values]
      );
      return res.json({success:true,privacy:{...privacyDefaults,...q.rows[0]}});
    }catch(error){return next(error);}
  });
  router.get("/blocks",async(req,res,next)=>{
    try{
      const q=await pool.query("SELECT b.blocked_id AS id,COALESCE(p.display_name,u.name) AS display_name,b.created_at FROM social_blocks b JOIN users u ON u.id=b.blocked_id LEFT JOIN social_profiles p ON p.user_id=u.id WHERE b.blocker_id=$1 ORDER BY b.created_at DESC",[userId(req)]);
      return res.json({success:true,blocks:q.rows});
    }catch(error){return next(error);}
  });
  router.delete("/blocks/:targetId",async(req,res,next)=>{
    if(!validId(req.params.targetId)||Number(req.params.targetId)===userId(req))return fail(res,400,"A valid target ID is required.");
    try{
      const q=await pool.query("DELETE FROM social_blocks WHERE blocker_id=$1 AND blocked_id=$2 RETURNING blocked_id",[userId(req),req.params.targetId]);
      if(!q.rows.length)return fail(res,404,"Blocked user not found.");
      return res.json({success:true,unblockedId:Number(q.rows[0].blocked_id)});
    }catch(error){return next(error);}
  });

  router.get("/moderation/reports",requireModerator,async(req,res,next)=>{
    const status=String(req.query.status||"pending");
    if(!["pending","reviewing","actioned","dismissed","all"].includes(status))return fail(res,400,"Unsupported report status.");
    const limit=Math.min(100,Math.max(1,Number.parseInt(req.query.limit,10)||30));
    const before=validId(req.query.before)?Number(req.query.before):null;
    try{
      const q=await pool.query(
        `SELECT r.id,r.reporter_id,r.target_user_id,r.post_id,r.message_id,r.reason,r.details,r.status,r.created_at,r.reviewed_by,r.reviewed_at,r.moderator_note,
          COALESCE(target.name,post_author.name,message_sender.name) AS target_name
         FROM social_reports r
         LEFT JOIN users target ON target.id=r.target_user_id
         LEFT JOIN social_posts p ON p.id=r.post_id
         LEFT JOIN users post_author ON post_author.id=p.author_id
         LEFT JOIN social_messages m ON m.id=r.message_id
         LEFT JOIN users message_sender ON message_sender.id=m.sender_id
         WHERE ($1='all' OR r.status=$1) AND ($2::bigint IS NULL OR r.id<$2)
         ORDER BY r.id DESC LIMIT $3`,
        [status,before,limit]
      );
      return res.json({success:true,reports:q.rows,limit});
    }catch(error){return next(error);}
  });
  router.patch("/moderation/reports/:reportId",requireModerator,async(req,res,next)=>{
    if(!validId(req.params.reportId))return fail(res,400,"A valid report ID is required.");
    const status=String(req.body?.status||""),note=String(req.body?.moderatorNote||"").trim();
    if(!["reviewing","actioned","dismissed"].includes(status))return fail(res,400,"Unsupported moderation decision.");
    if(note.length>2000)return fail(res,400,"Moderator note is too long.");
    try{
      const q=await pool.query(
        `UPDATE social_reports SET status=$2,reviewed_by=$3,reviewed_at=NOW(),moderator_note=$4
         WHERE id=$1 AND status IN ('pending','reviewing')
         RETURNING id,status,reviewed_by,reviewed_at,moderator_note`,
        [req.params.reportId,status,userId(req),note]
      );
      if(!q.rows.length)return fail(res,404,"Report not found or already closed.");
      return res.json({success:true,report:q.rows[0]});
    }catch(error){return next(error);}
  });
  router.post("/reports",async(req,res,next)=>{
    const body=req.body||{},type=String(body.resourceType||""),id=body.resourceId,reason=String(body.reason||""),details=String(body.details||"").trim();
    if(!["user","post","message"].includes(type)||!validId(id))return fail(res,400,"A valid report target is required.");
    if(!["spam","harassment","hate","violence","nudity","scam","impersonation","privacy","other"].includes(reason))return fail(res,400,"Unsupported report reason.");
    if(details.length>2000)return fail(res,400,"Report details are too long.");
    if(type==="user"&&Number(id)===userId(req))return fail(res,400,"You cannot report yourself.");
    try{
      let target;
      if(type==="user")target=await pool.query("SELECT id FROM users WHERE id=$1 AND id<>$2",[id,userId(req)]);
      else if(type==="post")target=await pool.query("SELECT id,author_id FROM social_posts WHERE id=$1",[id]);
      else target=await pool.query("SELECT msg.id,msg.sender_id FROM social_messages msg JOIN social_conversation_members m ON m.conversation_id=msg.conversation_id WHERE msg.id=$1 AND m.user_id=$2 AND (msg.expires_at IS NULL OR msg.expires_at>NOW())",[id,userId(req)]);
      if(!target.rows.length)return fail(res,404,"Report target not found.");
      const limit=await pool.query(
        `INSERT INTO social_action_limits(user_id,action,window_started_at,action_count)
         VALUES($1,'report',NOW(),1)
         ON CONFLICT(user_id,action) DO UPDATE SET
           window_started_at=CASE WHEN social_action_limits.window_started_at<=NOW()-INTERVAL '1 hour' THEN NOW() ELSE social_action_limits.window_started_at END,
           action_count=CASE WHEN social_action_limits.window_started_at<=NOW()-INTERVAL '1 hour' THEN 1 ELSE social_action_limits.action_count+1 END
         RETURNING action_count`,
        [userId(req)]
      );
      if(Number(limit.rows[0]?.action_count||0)>10)return fail(res,429,"Report limit reached. Try again later.");
      const column=type==="user"?"target_user_id":type==="post"?"post_id":"message_id";
      const q=await pool.query("INSERT INTO social_reports(reporter_id,"+column+",reason,details) VALUES($1,$2,$3,$4) RETURNING id,reason,status,created_at",[userId(req),id,reason,details]);
      return res.status(201).json({success:true,report:q.rows[0]});
    }catch(error){return next(error);}
  });

  router.post("/presence/heartbeat", async (req,res,next) => {
    try {
      const result=await pool.query(
        "INSERT INTO social_presence(user_id,last_seen_at) VALUES($1,NOW()) ON CONFLICT(user_id) DO UPDATE SET last_seen_at=NOW() RETURNING last_seen_at",
        [userId(req)]
      );
      return res.json({success:true,lastSeenAt:result.rows[0].last_seen_at});
    } catch(error){return next(error);}
  });

  router.delete("/presence", async (req,res,next) => {
    try {
      await pool.query("DELETE FROM social_presence WHERE user_id=$1",[userId(req)]);
      await pool.query("DELETE FROM social_typing WHERE user_id=$1",[userId(req)]);
      return res.json({success:true});
    } catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/presence", async (req,res,next) => {
    if(!validId(req.params.conversationId)) return fail(res,400,"Invalid conversation ID.");
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length) return fail(res,404,"Conversation not found.");
      const result=await pool.query(
        `SELECT m.user_id,
          CASE WHEN COALESCE(ps.online_status_visibility,'friends')='nobody' THEN NULL
               WHEN COALESCE(ps.online_status_visibility,'friends')='friends' AND NOT EXISTS(
                 SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=m.user_id
                   AND EXISTS(SELECT 1 FROM social_follows mutual WHERE mutual.follower_id=m.user_id AND mutual.followed_id=$2)
               ) THEN NULL ELSE p.last_seen_at END AS last_seen_at,
          CASE WHEN COALESCE(ps.online_status_visibility,'friends')='nobody' THEN FALSE
               WHEN COALESCE(ps.online_status_visibility,'friends')='friends' AND NOT EXISTS(
                 SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=m.user_id
                   AND EXISTS(SELECT 1 FROM social_follows mutual WHERE mutual.follower_id=m.user_id AND mutual.followed_id=$2)
               ) THEN FALSE ELSE (p.last_seen_at >= NOW() - INTERVAL '75 seconds') END AS online
         FROM social_conversation_members m
         LEFT JOIN social_presence p ON p.user_id=m.user_id
         LEFT JOIN social_privacy_settings ps ON ps.user_id=m.user_id
         WHERE m.conversation_id=$1 AND m.user_id<>$2
         ORDER BY m.user_id`,
        [req.params.conversationId,userId(req)]
      );
      return res.json({success:true,members:result.rows});
    } catch(error){return next(error);}
  });

  router.put("/conversations/:conversationId/typing", async (req,res,next) => {
    if(!validId(req.params.conversationId)) return fail(res,400,"Invalid conversation ID.");
    const isTyping=req.body?.isTyping===true;
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length) return fail(res,404,"Conversation not found.");
      if(isTyping) await pool.query(
        "INSERT INTO social_typing(conversation_id,user_id,updated_at) VALUES($1,$2,NOW()) ON CONFLICT(conversation_id,user_id) DO UPDATE SET updated_at=NOW()",
        [req.params.conversationId,userId(req)]
      );
      else await pool.query("DELETE FROM social_typing WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      return res.json({success:true,isTyping});
    } catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/typing", async (req,res,next) => {
    if(!validId(req.params.conversationId)) return fail(res,400,"Invalid conversation ID.");
    try {
      const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
      if(!member.rows.length) return fail(res,404,"Conversation not found.");
      const result=await pool.query(
        `SELECT t.user_id FROM social_typing t
         JOIN social_conversation_members m ON m.conversation_id=t.conversation_id AND m.user_id=t.user_id
         WHERE t.conversation_id=$1 AND t.user_id<>$2 AND t.updated_at >= NOW() - INTERVAL '8 seconds'
         ORDER BY t.updated_at DESC`,
        [req.params.conversationId,userId(req)]
      );
      return res.json({success:true,typingUsers:result.rows.map(row=>Number(row.user_id))});
    } catch(error){return next(error);}
  });

  router.get("/messages/media/:mediaId/content", async (req,res,next) => {
    if(!validId(req.params.mediaId)) return fail(res,400,"Invalid media ID.");
    try {
      const result=await pool.query(
        `SELECT a.file_name,a.mime_type,a.content FROM social_media_assets a
         WHERE a.id=$1 AND EXISTS(
           SELECT 1 FROM social_messages msg
           JOIN social_conversation_members member ON member.conversation_id=msg.conversation_id
           WHERE member.user_id=$2 AND (msg.expires_at IS NULL OR msg.expires_at>NOW())
             AND NOT EXISTS(
               SELECT 1 FROM social_message_hidden_for hidden
               WHERE hidden.message_id=msg.id AND hidden.user_id=$2
             )
             AND msg.media @> jsonb_build_array(jsonb_build_object('mediaId',a.id::text))
         )`,
        [req.params.mediaId,userId(req)]
      );
      if(!result.rows.length) return fail(res,404,"Message attachment not found.");
      const asset=result.rows[0], name=String(asset.file_name||"attachment").replace(/[^a-zA-Z0-9._ -]/g,"_").slice(0,120);
      return res.status(200).set("Content-Type",asset.mime_type).set("Content-Disposition","inline; filename=\""+name+"\"").set("X-Content-Type-Options","nosniff").set("Cache-Control","private, max-age=300").send(asset.content);
    } catch(error){return next(error);}
  });


  router.post("/conversations/:conversationId/invites", async (req,res,next) => {
    if(!validId(req.params.conversationId))return fail(res,400,"Invalid conversation ID.");
    const ttlHours=Number(req.body?.ttlHours??168),maxUses=Number(req.body?.maxUses??50);
    if(!Number.isInteger(ttlHours)||ttlHours<1||ttlHours>720||!Number.isInteger(maxUses)||maxUses<1||maxUses>50)
      return fail(res,400,"Invite expiry must be 1–720 hours and maxUses 1–50.");
    try {
      const permission=await pool.query(
        "SELECT 1 FROM social_conversations c JOIN social_conversation_members m ON m.conversation_id=c.id WHERE c.id=$1 AND c.is_group=TRUE AND m.user_id=$2 AND m.role IN ('owner','admin')",
        [req.params.conversationId,userId(req)]
      );
      if(!permission.rows.length)return fail(res,403,"Only group owners and admins can create invite links.");
      const crypto=require("node:crypto");
      const token=crypto.randomBytes(32).toString("base64url");
      const tokenHash=crypto.createHash("sha256").update(token).digest("hex");
      const result=await pool.query(
        "INSERT INTO social_group_invites(conversation_id,token_hash,created_by,expires_at,max_uses) VALUES($1,$2,$3,NOW()+($4::int * INTERVAL '1 hour'),$5) RETURNING id,expires_at,max_uses",
        [req.params.conversationId,tokenHash,userId(req),ttlHours,maxUses]
      );
      return res.status(201).json({success:true,invite:{...result.rows[0],token}});
    } catch(error){return next(error);}
  });

  router.get("/conversations/:conversationId/invites", async (req,res,next) => {
    if(!validId(req.params.conversationId))return fail(res,400,"Invalid conversation ID.");
    try {
      const result=await pool.query(
        "SELECT i.id,i.expires_at,i.max_uses,i.use_count,i.created_at FROM social_group_invites i JOIN social_conversation_members m ON m.conversation_id=i.conversation_id AND m.user_id=$2 AND m.role IN ('owner','admin') WHERE i.conversation_id=$1 AND i.revoked_at IS NULL AND i.expires_at>NOW() ORDER BY i.created_at DESC LIMIT 50",
        [req.params.conversationId,userId(req)]
      );
      const permission=await pool.query("SELECT 1 FROM social_conversation_members m JOIN social_conversations c ON c.id=m.conversation_id WHERE m.conversation_id=$1 AND m.user_id=$2 AND c.is_group=TRUE AND m.role IN ('owner','admin')",[req.params.conversationId,userId(req)]);
      if(!permission.rows.length)return fail(res,403,"Only group owners and admins can view active invite links.");
      return res.json({success:true,invites:result.rows});
    } catch(error){return next(error);}
  });

  router.delete("/conversations/:conversationId/invites/:inviteId", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.params.inviteId))return fail(res,400,"Invalid group or invite ID.");
    try {
      const result=await pool.query(
        "UPDATE social_group_invites i SET revoked_at=NOW() WHERE i.id=$1 AND i.conversation_id=$2 AND i.revoked_at IS NULL AND EXISTS(SELECT 1 FROM social_conversation_members m WHERE m.conversation_id=i.conversation_id AND m.user_id=$3 AND m.role IN ('owner','admin')) RETURNING i.id",
        [req.params.inviteId,req.params.conversationId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Active invite not found or permission denied.");
      return res.json({success:true,revoked:true});
    } catch(error){return next(error);}
  });

  router.post("/group-invites/:token/join", async (req,res,next) => {
    const token=String(req.params.token||"");
    if(!/^[A-Za-z0-9_-]{40,60}$/.test(token))return fail(res,400,"Invalid invite token.");
    const crypto=require("node:crypto");
    const tokenHash=crypto.createHash("sha256").update(token).digest("hex");
    let client=null;
    try {
      client=typeof pool.connect==="function"?await pool.connect():null;
      const db=client||pool;if(client)await db.query("BEGIN");
      const invite=await db.query(
        "SELECT i.id,i.conversation_id FROM social_group_invites i JOIN social_conversations c ON c.id=i.conversation_id WHERE i.token_hash=$1 AND i.revoked_at IS NULL AND i.expires_at>NOW() AND i.use_count<i.max_uses AND c.is_group=TRUE FOR UPDATE OF i,c",
        [tokenHash]
      );
      if(!invite.rows.length){if(client)await db.query("ROLLBACK");return fail(res,404,"Invite link is invalid, expired, revoked or full.");}
      const conversationId=invite.rows[0].conversation_id,me=userId(req);
      const existing=await db.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[conversationId,me]);
      if(existing.rows.length){if(client)await db.query("ROLLBACK");return fail(res,409,"You are already a group member.");}
      const group=await db.query("SELECT 1 FROM social_conversations c WHERE c.id=$1 AND (SELECT COUNT(*) FROM social_conversation_members m WHERE m.conversation_id=c.id)<50",[conversationId]);
      if(!group.rows.length){if(client)await db.query("ROLLBACK");return fail(res,409,"This group has reached its 50-member limit.");}
      const blocked=await db.query("SELECT 1 FROM social_blocks b JOIN social_conversation_members m ON m.conversation_id=$1 WHERE (b.blocker_id=m.user_id AND b.blocked_id=$2) OR (b.blocker_id=$2 AND b.blocked_id=m.user_id) LIMIT 1",[conversationId,me]);
      if(blocked.rows.length){if(client)await db.query("ROLLBACK");return fail(res,403,"You cannot join this group because a block exists with a participant.");}
      await db.query("INSERT INTO social_conversation_members(conversation_id,user_id,role) VALUES($1,$2,'member')",[conversationId,me]);
      await db.query("UPDATE social_group_invites SET use_count=use_count+1 WHERE id=$1",[invite.rows[0].id]);
      if(client)await db.query("COMMIT");
      return res.status(200).json({success:true,conversationId});
    } catch(error){if(client)await client.query("ROLLBACK");return next(error);}
    finally{if(client)client.release();}
  });

  router.get("/conversations/:conversationId/members", async (req,res,next) => {
    if(!validId(req.params.conversationId)) return fail(res,400,"Invalid conversation ID.");
    try {
      const result=await pool.query(
        `SELECT m.user_id,COALESCE(p.display_name,u.name) AS display_name,m.role,m.joined_at
         FROM social_conversation_members m
         JOIN users u ON u.id=m.user_id
         LEFT JOIN social_profiles p ON p.user_id=u.id
         WHERE m.conversation_id=$1
           AND EXISTS(SELECT 1 FROM social_conversation_members mine WHERE mine.conversation_id=$1 AND mine.user_id=$2)
         ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,display_name`,
        [req.params.conversationId,userId(req)]
      );
      if(!result.rows.length) {
        const member=await pool.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,userId(req)]);
        if(!member.rows.length)return fail(res,404,"Conversation not found.");
      }
      return res.json({success:true,members:result.rows});
    } catch(error){return next(error);}
  });

  router.patch("/conversations/:conversationId", async (req,res,next) => {
    if(!validId(req.params.conversationId)) return fail(res,400,"Invalid conversation ID.");
    const title=String(req.body?.title||"").trim().slice(0,100);
    if(!title)return fail(res,400,"Group title is required.");
    try {
      const updated=await pool.query(
        `UPDATE social_conversations c SET title=$3,updated_at=NOW()
         WHERE c.id=$1 AND c.is_group=TRUE
           AND EXISTS(SELECT 1 FROM social_conversation_members m WHERE m.conversation_id=c.id AND m.user_id=$2 AND m.role IN ('owner','admin'))
         RETURNING c.id,c.title,c.is_group,c.updated_at`,
        [req.params.conversationId,userId(req),title]
      );
      if(!updated.rows.length)return fail(res,404,"Group not found or you do not have permission to rename it.");
      return res.json({success:true,conversation:updated.rows[0]});
    } catch(error){return next(error);}
  });

  router.post("/conversations/:conversationId/members", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.body?.memberId))return fail(res,400,"Valid conversationId and memberId are required.");
    const memberId=Number(req.body.memberId);
    let client=null;
    try {
      client=typeof pool.connect==="function"?await pool.connect():null;
      const db=client||pool;
      if(client)await db.query("BEGIN");
      const group=await db.query(
        `SELECT c.id FROM social_conversations c
         JOIN social_conversation_members actor ON actor.conversation_id=c.id AND actor.user_id=$2 AND actor.role IN ('owner','admin')
         WHERE c.id=$1 AND c.is_group=TRUE
           AND (SELECT COUNT(*) FROM social_conversation_members WHERE conversation_id=c.id)<50
         FOR UPDATE OF c`,
        [req.params.conversationId,userId(req)]
      );
      if(!group.rows.length){if(client)await db.query("ROLLBACK");return fail(res,404,"Group not found, permission denied, or group is full.");}
      const blocked=await db.query(
        `SELECT 1 FROM social_blocks b
         JOIN social_conversation_members member ON member.conversation_id=$1
         WHERE (b.blocker_id=member.user_id AND b.blocked_id=$2)
            OR (b.blocker_id=$2 AND b.blocked_id=member.user_id)
         LIMIT 1`,
        [req.params.conversationId,memberId]
      );
      if(blocked.rows.length){if(client)await db.query("ROLLBACK");return fail(res,403,"This member cannot be added because a block exists with a group participant.");}
      const added=await db.query(
        `INSERT INTO social_conversation_members(conversation_id,user_id,role)
         SELECT $1,$2,'member' WHERE EXISTS(SELECT 1 FROM users WHERE id=$2)
         ON CONFLICT(conversation_id,user_id) DO NOTHING RETURNING conversation_id,user_id,role,joined_at`,
        [req.params.conversationId,memberId]
      );
      if(!added.rows.length){if(client)await db.query("ROLLBACK");return fail(res,404,"User not found or already a group member.");}
      if(client)await db.query("COMMIT");
      return res.status(201).json({success:true,member:added.rows[0]});
    } catch(error){if(client)await client.query("ROLLBACK");return next(error);}
    finally{if(client)client.release();}
  });

  router.patch("/conversations/:conversationId/members/:memberId/role", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.params.memberId))return fail(res,400,"Invalid conversation or member ID.");
    const role=String(req.body?.role||"");
    if(!["admin","member"].includes(role))return fail(res,400,"Role must be admin or member.");
    try {
      const updated=await pool.query(
        `UPDATE social_conversation_members target SET role=$4
         WHERE target.conversation_id=$1 AND target.user_id=$3 AND target.role<>'owner'
           AND EXISTS(SELECT 1 FROM social_conversation_members actor WHERE actor.conversation_id=$1 AND actor.user_id=$2 AND actor.role='owner')
         RETURNING target.user_id,target.role`,
        [req.params.conversationId,userId(req),req.params.memberId,role]
      );
      if(!updated.rows.length)return fail(res,404,"Member not found or only the group owner can change roles.");
      return res.json({success:true,member:updated.rows[0]});
    } catch(error){return next(error);}
  });

  router.delete("/conversations/:conversationId/members/:memberId", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.params.memberId))return fail(res,400,"Invalid conversation or member ID.");
    try {
      const removed=await pool.query(
        `DELETE FROM social_conversation_members target
         WHERE target.conversation_id=$1 AND target.user_id=$3 AND target.role<>'owner'
           AND (
             target.user_id=$2 OR EXISTS(
               SELECT 1 FROM social_conversation_members actor
               WHERE actor.conversation_id=$1 AND actor.user_id=$2
                 AND (actor.role='owner' OR (actor.role='admin' AND target.role='member'))
             )
           )
         RETURNING target.user_id`,
        [req.params.conversationId,userId(req),req.params.memberId]
      );
      if(!removed.rows.length)return fail(res,404,"Member not found or you do not have permission to remove them.");
      await pool.query("DELETE FROM social_typing WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,req.params.memberId]);
      return res.json({success:true,removedUserId:Number(req.params.memberId)});
    } catch(error){return next(error);}
  });

  router.post("/conversations/:conversationId/transfer-ownership", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.body?.memberId))return fail(res,400,"Valid conversation and member IDs are required.");
    const newOwner=Number(req.body.memberId),me=userId(req);
    if(newOwner===me)return fail(res,400,"Choose another group member.");
    let client=null;
    try {
      client=typeof pool.connect==="function"?await pool.connect():null;
      const db=client||pool;
      if(client)await db.query("BEGIN");
      const owner=await db.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2 AND role='owner'",[req.params.conversationId,me]);
      if(!owner.rows.length){if(client)await db.query("ROLLBACK");return fail(res,403,"Only the group owner can transfer ownership.");}
      const target=await db.query("SELECT 1 FROM social_conversation_members WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,newOwner]);
      if(!target.rows.length){if(client)await db.query("ROLLBACK");return fail(res,404,"New owner must already be a group member.");}
      await db.query("UPDATE social_conversation_members SET role='admin' WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,me]);
      await db.query("UPDATE social_conversation_members SET role='owner' WHERE conversation_id=$1 AND user_id=$2",[req.params.conversationId,newOwner]);
      if(client)await db.query("COMMIT");
      return res.json({success:true,ownerId:newOwner});
    } catch(error){if(client)await db.query("ROLLBACK");return next(error);}
    finally{if(client)client.release();}
  });

  router.get("/calls/ice-servers", async (req,res) => {
    const iceServers=[{urls:"stun:stun.l.google.com:19302"}];
    const sharedSecret=String(process.env.IRHCF_TURN_SHARED_SECRET||"");
    const urls=String(process.env.IRHCF_TURN_URLS||"").split(",").map(value=>value.trim()).filter(value=>/^turns?:/i.test(value));
    if(sharedSecret&&urls.length){
      const expiresAt=Math.floor(Date.now()/1000)+3600;
      const username=expiresAt+":"+userId(req);
      const credential=crypto.createHmac("sha1",sharedSecret).update(username).digest("base64");
      iceServers.push({urls,username,credential});
    }
    return res.json({success:true,iceServers,turnConfigured:iceServers.length>1});
  });

  router.post("/conversations/:conversationId/calls", async (req,res,next) => {
    if(!validId(req.params.conversationId)||!validId(req.body?.targetUserId))return fail(res,400,"Valid conversation and target user IDs are required.");
    const callerId=userId(req),calleeId=Number(req.body.targetUserId),callType=String(req.body?.callType||"audio");
    if(callerId===calleeId)return fail(res,400,"You cannot call yourself.");
    if(!["audio","video"].includes(callType))return fail(res,400,"Call type must be audio or video.");
    try {
      const participants=await pool.query(
        "SELECT user_id FROM social_conversation_members WHERE conversation_id=$1 AND user_id=ANY($2::int[])",
        [req.params.conversationId,[callerId,calleeId]]
      );
      if(participants.rows.length!==2)return fail(res,404,"Both callers must belong to this conversation.");
      const blocked=await pool.query("SELECT 1 FROM social_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1) LIMIT 1",[callerId,calleeId]);
      if(blocked.rows.length)return fail(res,403,"Calls are unavailable because a block exists.");
      await pool.query("UPDATE social_calls SET status='expired',ended_at=NOW() WHERE conversation_id=$1 AND status='ringing' AND expires_at<=NOW()",[req.params.conversationId]);
      const result=await pool.query(
        "INSERT INTO social_calls(conversation_id,caller_id,callee_id,call_type,status,expires_at) VALUES($1,$2,$3,$4,'ringing',NOW()+INTERVAL '60 seconds') RETURNING id,conversation_id,caller_id,callee_id,call_type,status,created_at,expires_at",
        [req.params.conversationId,callerId,calleeId,callType]
      );
      return res.status(201).json({success:true,call:result.rows[0]});
    } catch(error){if(error.code==="23505")return fail(res,409,"This conversation already has an active call.");return next(error);}
  });

  router.get("/calls/history", async (req,res,next) => {
    const limitValue=req.query.limit==null?20:Number(req.query.limit);
    const limit=Number.isSafeInteger(limitValue)&&limitValue>0?Math.min(50,limitValue):20;
    const beforeId=req.query.beforeId==null?null:String(req.query.beforeId);
    if(beforeId!==null&&!validId(beforeId))return fail(res,400,"Invalid call history cursor.");
    try{
      const result=await pool.query(
        "SELECT c.id::text AS id,c.conversation_id::text AS conversation_id,CASE WHEN c.caller_id=$1 THEN c.callee_id ELSE c.caller_id END AS peer_user_id,COALESCE(NULLIF(p.display_name,''),u.name) AS peer_name,CASE WHEN c.caller_id=$1 THEN 'outgoing' ELSE 'incoming' END AS direction,c.call_type,c.status,CASE WHEN c.status='rejected' AND c.callee_id=$1 THEN 'missed' WHEN c.status='rejected' AND c.caller_id=$1 THEN 'declined' WHEN c.status='ringing' AND c.expires_at<=NOW() AND c.callee_id=$1 THEN 'missed' WHEN c.status='ringing' AND c.expires_at<=NOW() THEN 'expired' ELSE c.status END AS result,c.created_at,c.accepted_at,c.ended_at,CASE WHEN c.accepted_at IS NULL THEN 0 ELSE GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (COALESCE(c.ended_at,NOW())-c.accepted_at)))::int) END AS duration_seconds FROM social_calls c JOIN users u ON u.id=CASE WHEN c.caller_id=$1 THEN c.callee_id ELSE c.caller_id END LEFT JOIN social_profiles p ON p.user_id=u.id WHERE (c.caller_id=$1 OR c.callee_id=$1) AND ($2::bigint IS NULL OR c.id<$2::bigint) ORDER BY c.created_at DESC,c.id DESC LIMIT $3",
        [userId(req),beforeId,limit+1]
      );
      const hasMore=result.rows.length>limit,calls=result.rows.slice(0,limit);
      return res.json({success:true,calls,nextBeforeId:hasMore&&calls.length?String(calls[calls.length-1].id):null});
    }catch(error){return next(error);}
  });

  router.get("/calls/incoming", async (req,res,next) => {
    try {
      const result=await pool.query(
        "SELECT c.id,c.conversation_id,c.caller_id,c.callee_id,COALESCE(p.display_name,u.name) AS caller_name,c.call_type,c.status,c.created_at,c.expires_at FROM social_calls c JOIN users u ON u.id=c.caller_id LEFT JOIN social_profiles p ON p.user_id=u.id WHERE c.callee_id=$1 AND c.status='ringing' AND c.expires_at>NOW() ORDER BY c.created_at DESC LIMIT 20",
        [userId(req)]
      );
      return res.json({success:true,calls:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/calls/:callId/accept", async (req,res,next) => {
    if(!validId(req.params.callId))return fail(res,400,"Invalid call ID.");
    try {
      const result=await pool.query(
        "UPDATE social_calls SET status='accepted',accepted_at=NOW() WHERE id=$1 AND callee_id=$2 AND status='ringing' AND expires_at>NOW() RETURNING id,conversation_id,caller_id,callee_id,call_type,status,accepted_at",
        [req.params.callId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Incoming call not found or it has expired.");
      return res.json({success:true,call:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.post("/calls/:callId/reject", async (req,res,next) => {
    if(!validId(req.params.callId))return fail(res,400,"Invalid call ID.");
    try {
      const result=await pool.query(
        "UPDATE social_calls SET status='rejected',ended_at=NOW() WHERE id=$1 AND callee_id=$2 AND status='ringing' RETURNING id",
        [req.params.callId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Incoming call not found.");
      return res.json({success:true});
    } catch(error){return next(error);}
  });

  router.post("/calls/:callId/end", async (req,res,next) => {
    if(!validId(req.params.callId))return fail(res,400,"Invalid call ID.");
    try {
      const result=await pool.query(
        "UPDATE social_calls SET status='ended',ended_at=NOW() WHERE id=$1 AND (caller_id=$2 OR callee_id=$2) AND status IN ('ringing','accepted') RETURNING id",
        [req.params.callId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Active call not found.");
      return res.json({success:true});
    } catch(error){return next(error);}
  });

  router.post("/calls/:callId/signals", async (req,res,next) => {
    if(!validId(req.params.callId))return fail(res,400,"Invalid call ID.");
    const signalType=String(req.body?.signalType||"");
    const payload=req.body?.payload;
    if(!["offer","answer","ice"].includes(signalType)||!payload||typeof payload!=="object"||Array.isArray(payload))return fail(res,400,"Invalid call signal.");
    if(Buffer.byteLength(JSON.stringify(payload),"utf8")>16384)return fail(res,413,"Call signal is too large.");
    try {
      const call=await pool.query(
        "SELECT caller_id,callee_id,status FROM social_calls WHERE id=$1 AND (caller_id=$2 OR callee_id=$2) AND status IN ('ringing','accepted')",
        [req.params.callId,userId(req)]
      );
      if(!call.rows.length)return fail(res,404,"Active call not found.");
      const row=call.rows[0],senderId=userId(req);
      if(signalType==="offer"&&Number(row.caller_id)!==senderId)return fail(res,403,"Only the caller can send an offer.");
      if(signalType==="answer"&&Number(row.callee_id)!==senderId)return fail(res,403,"Only the recipient can send an answer.");
      const inserted=await pool.query(
        "INSERT INTO social_call_signals(call_id,sender_id,signal_type,payload) VALUES($1,$2,$3,$4::jsonb) RETURNING id,created_at",
        [req.params.callId,senderId,signalType,JSON.stringify(payload)]
      );
      return res.status(201).json({success:true,signal:inserted.rows[0]});
    } catch(error){return next(error);}
  });

  router.get("/calls/:callId/signals", async (req,res,next) => {
    if(!validId(req.params.callId))return fail(res,400,"Invalid call ID.");
    const afterId=req.query.afterId==null?0:Number(req.query.afterId);
    if(!Number.isSafeInteger(afterId)||afterId<0)return fail(res,400,"Invalid signal cursor.");
    try {
      const member=await pool.query("SELECT status FROM social_calls WHERE id=$1 AND (caller_id=$2 OR callee_id=$2)",[req.params.callId,userId(req)]);
      if(!member.rows.length)return fail(res,404,"Call not found.");
      const result=await pool.query(
        "SELECT id,sender_id,signal_type,payload,created_at FROM social_call_signals WHERE call_id=$1 AND sender_id<>$2 AND id>$3 ORDER BY id ASC LIMIT 100",
        [req.params.callId,userId(req),afterId]
      );
      return res.json({success:true,callStatus:member.rows[0].status,signals:result.rows});
    } catch(error){return next(error);}
  });

  router.get("/channels", async (req,res,next) => {
    try {
      const result=await pool.query(
        "SELECT c.id,c.owner_id,c.name,c.description,c.visibility,c.created_at,c.updated_at,mine.role AS my_role,(SELECT COUNT(*) FROM social_channel_members m WHERE m.channel_id=c.id)::int AS member_count,(SELECT COUNT(*) FROM social_channel_subscriptions sub WHERE sub.channel_id=c.id)::int AS subscriber_count,EXISTS(SELECT 1 FROM social_channel_subscriptions sub WHERE sub.channel_id=c.id AND sub.user_id=$1) AS subscribed_by_me FROM social_channels c LEFT JOIN social_channel_members mine ON mine.channel_id=c.id AND mine.user_id=$1 WHERE (c.visibility='public' OR mine.user_id=$1) AND ($2='' OR c.name ILIKE '%'||$2||'%' OR c.description ILIKE '%'||$2||'%') ORDER BY (mine.user_id IS NOT NULL) DESC,c.created_at DESC LIMIT 100",
        [userId(req),String(req.query.q||"").trim().slice(0,80)]
      );
      return res.json({success:true,channels:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/channels", async (req,res,next) => {
    const name=String(req.body?.name||"").trim().slice(0,80);
    const description=String(req.body?.description||"").trim().slice(0,500);
    const visibility=String(req.body?.visibility||"public");
    if(name.length<2)return fail(res,400,"Channel name must contain at least two characters.");
    if(!["public","private"].includes(visibility))return fail(res,400,"Channel visibility must be public or private.");
    let client=null;
    try {
      client=typeof pool.connect==="function"?await pool.connect():null;
      const db=client||pool;if(client)await db.query("BEGIN");
      const result=await db.query("INSERT INTO social_channels(owner_id,name,description,visibility) VALUES($1,$2,$3,$4) RETURNING id,owner_id,name,description,visibility,created_at,updated_at",[userId(req),name,description,visibility]);
      const channel=result.rows[0];
      await db.query("INSERT INTO social_channel_members(channel_id,user_id,role) VALUES($1,$2,'owner')",[channel.id,userId(req)]);
      if(client)await db.query("COMMIT");
      return res.status(201).json({success:true,channel:{...channel,my_role:"owner",member_count:1}});
    } catch(error){if(client){try{await client.query("ROLLBACK");}catch(e){}}return next(error);}
    finally{if(client)client.release();}
  });

  router.post("/channels/:channelId/subscribe",async(req,res,next)=>{
    if(!validId(req.params.channelId))return fail(res,400,"Invalid channel ID.");
    try{
      const result=await pool.query(
        "INSERT INTO social_channel_subscriptions(channel_id,user_id) SELECT c.id,$2 FROM social_channels c WHERE c.id=$1 AND c.visibility='public' ON CONFLICT(channel_id,user_id) DO NOTHING RETURNING channel_id,user_id,created_at",
        [req.params.channelId,userId(req)]
      );
      if(!result.rows.length){
        const exists=await pool.query("SELECT 1 FROM social_channel_subscriptions sub JOIN social_channels c ON c.id=sub.channel_id WHERE sub.channel_id=$1 AND sub.user_id=$2 AND c.visibility='public'",[req.params.channelId,userId(req)]);
        if(!exists.rows.length)return fail(res,404,"Public creator channel not found.");
      }
      return res.status(result.rows.length?201:200).json({success:true,subscribed:true,subscription:result.rows[0]||null});
    }catch(error){return next(error);}
  });

  router.delete("/channels/:channelId/subscribe",async(req,res,next)=>{
    if(!validId(req.params.channelId))return fail(res,400,"Invalid channel ID.");
    try{
      const result=await pool.query("DELETE FROM social_channel_subscriptions sub USING social_channels c WHERE sub.channel_id=c.id AND sub.channel_id=$1 AND sub.user_id=$2 AND c.owner_id<>$2 RETURNING sub.channel_id",[req.params.channelId,userId(req)]);
      if(!result.rows.length)return fail(res,404,"Subscription not found or channel owner cannot unsubscribe from their own channel.");
      return res.json({success:true,subscribed:false,channelId:Number(req.params.channelId)});
    }catch(error){return next(error);}
  });

  router.get("/live-sessions",async(req,res,next)=>{
    try{
      const result=await pool.query(
        `SELECT live.id,live.channel_id,live.host_id,live.title,live.description,live.status,live.scheduled_at,live.started_at,live.ended_at,live.created_at,c.name AS channel_name,COALESCE(profile.display_name,u.name) AS host_name,
          (SELECT COUNT(*)::int FROM social_live_session_viewers v WHERE v.session_id=live.id AND v.last_seen_at>NOW()-INTERVAL '90 seconds') AS viewer_count,
          EXISTS(SELECT 1 FROM social_live_session_viewers v WHERE v.session_id=live.id AND v.user_id=$1 AND v.last_seen_at>NOW()-INTERVAL '90 seconds') AS joined_by_me,
          (live.host_id=$1) AS is_host
         FROM social_live_sessions live JOIN social_channels c ON c.id=live.channel_id JOIN users u ON u.id=live.host_id LEFT JOIN social_profiles profile ON profile.user_id=u.id
         WHERE live.status IN ('scheduled','live') AND c.visibility='public'
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=live.host_id) OR (b.blocker_id=live.host_id AND b.blocked_id=$1))
         ORDER BY CASE live.status WHEN 'live' THEN 0 ELSE 1 END,live.scheduled_at ASC NULLS LAST,live.created_at DESC LIMIT 100`,
        [userId(req)]
      );
      return res.json({success:true,sessions:result.rows,transport:{available:true,mode:"browser-webrtc-p2p",scalable:false,turnRelayConfigured:false,reason:"Direct browser WebRTC is enabled; connectivity may fail behind restrictive NAT/firewalls because no TURN relay or SFU is configured."}});
    }catch(error){return next(error);}
  });

  router.post("/channels/:channelId/live-sessions",async(req,res,next)=>{
    if(!validId(req.params.channelId))return fail(res,400,"Invalid channel ID.");
    const title=String(req.body?.title||"").trim().slice(0,120),description=String(req.body?.description||"").trim().slice(0,1000);
    if(title.length<2)return fail(res,400,"Live session title must contain at least two characters.");
    let scheduledAt=null;
    if(req.body?.scheduledAt){const date=new Date(req.body.scheduledAt);if(!Number.isFinite(date.getTime())||date.getTime()<Date.now()-60000)return fail(res,400,"Choose a valid future schedule.");scheduledAt=date.toISOString();}
    try{
      const permission=await pool.query("SELECT 1 FROM social_channel_members WHERE channel_id=$1 AND user_id=$2 AND role IN ('owner','moderator')",[req.params.channelId,userId(req)]);
      if(!permission.rows.length)return fail(res,403,"Only channel owners or moderators can create live sessions.");
      const result=await pool.query("INSERT INTO social_live_sessions(channel_id,host_id,title,description,scheduled_at) SELECT c.id,$2,$3,$4,$5 FROM social_channels c WHERE c.id=$1 AND c.visibility='public' RETURNING id,channel_id,host_id,title,description,status,scheduled_at,created_at",[req.params.channelId,userId(req),title,description,scheduledAt]);
      if(!result.rows.length)return fail(res,404,"Public creator channel not found.");
      return res.status(201).json({success:true,session:result.rows[0],videoTransportReady:true});
    }catch(error){return next(error);}
  });

  router.post("/live-sessions/:sessionId/start",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    try{
      const result=await pool.query("UPDATE social_live_sessions SET status='live',started_at=NOW(),updated_at=NOW() WHERE id=$1 AND host_id=$2 AND status='scheduled' AND (scheduled_at IS NULL OR scheduled_at<=NOW()+INTERVAL '15 minutes') RETURNING id,channel_id,host_id,title,status,started_at",[req.params.sessionId,userId(req)]);
      if(!result.rows.length)return fail(res,404,"Scheduled session not found, not owned by you, or not ready to start.");
      return res.json({success:true,session:result.rows[0],videoTransportReady:true,transport:{mode:"browser-webrtc-p2p",turnRelayConfigured:false,scalable:false}});
    }catch(error){return next(error);}
  });

  router.post("/live-sessions/:sessionId/end",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    try{
      const result=await pool.query("UPDATE social_live_sessions SET status='ended',ended_at=NOW(),updated_at=NOW() WHERE id=$1 AND host_id=$2 AND status='live' RETURNING id,status,ended_at",[req.params.sessionId,userId(req)]);
      if(!result.rows.length)return fail(res,404,"Live session not found, not owned by you, or already ended.");
      return res.json({success:true,session:result.rows[0]});
    }catch(error){return next(error);}
  });

  router.post("/live-sessions/:sessionId/join",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    try{
      const result=await pool.query(
        `INSERT INTO social_live_session_viewers(session_id,user_id)
         SELECT live.id,$2 FROM social_live_sessions live JOIN social_channels c ON c.id=live.channel_id
         WHERE live.id=$1 AND live.status='live' AND c.visibility='public'
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=live.host_id) OR (b.blocker_id=live.host_id AND b.blocked_id=$2))
         ON CONFLICT(session_id,user_id) DO UPDATE SET last_seen_at=NOW()
         RETURNING session_id,user_id,joined_at,last_seen_at`,
        [req.params.sessionId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Live session is not currently available.");
      return res.status(200).json({success:true,joined:true,presence:result.rows[0]});
    }catch(error){return next(error);}
  });

  router.post("/live-sessions/:sessionId/presence",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    try{
      const result=await pool.query(
        `INSERT INTO social_live_session_viewers(session_id,user_id)
         SELECT live.id,$2 FROM social_live_sessions live JOIN social_channels c ON c.id=live.channel_id
         WHERE live.id=$1 AND live.status='live' AND c.visibility='public'
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=live.host_id) OR (b.blocker_id=live.host_id AND b.blocked_id=$2))
         ON CONFLICT(session_id,user_id) DO UPDATE SET last_seen_at=NOW()
         RETURNING session_id,user_id,last_seen_at`,
        [req.params.sessionId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Live session is no longer active.");
      return res.json({success:true,presence:result.rows[0]});
    }catch(error){return next(error);}
  });

  router.post("/live-sessions/:sessionId/leave",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    try{
      await pool.query("DELETE FROM social_live_session_viewers WHERE session_id=$1 AND user_id=$2",[req.params.sessionId,userId(req)]);
      return res.json({success:true,joined:false});
    }catch(error){return next(error);}
  });

  router.get("/live-sessions/:sessionId/participants",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    try{
      const access=await pool.query("SELECT host_id FROM social_live_sessions WHERE id=$1 AND status='live'",[req.params.sessionId]);
      if(!access.rows.length)return fail(res,404,"Live room not found.");
      if(Number(access.rows[0].host_id)!==userId(req))return fail(res,403,"Only the live host can list active viewers.");
      const result=await pool.query(
        `SELECT v.user_id,COALESCE(p.display_name,u.name) AS display_name
         FROM social_live_session_viewers v JOIN users u ON u.id=v.user_id
         LEFT JOIN social_profiles p ON p.user_id=u.id
         WHERE v.session_id=$1 AND v.last_seen_at>NOW()-INTERVAL '90 seconds'
           AND v.user_id<>$2
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=v.user_id) OR (b.blocker_id=v.user_id AND b.blocked_id=$2))
         ORDER BY v.last_seen_at DESC LIMIT 50`,
        [req.params.sessionId,userId(req)]
      );
      return res.json({success:true,participants:result.rows});
    }catch(error){return next(error);}
  });

  router.post("/live-sessions/:sessionId/signals",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    const signalType=String(req.body?.signalType||"");
    const recipientId=Number(req.body?.recipientId);
    const payload=req.body?.payload===undefined?{}:req.body.payload;
    if(!["offer","answer","ice","leave"].includes(signalType)||!validId(recipientId)||recipientId===userId(req)||!payload||typeof payload!=="object"||Array.isArray(payload))return fail(res,400,"Invalid live signal.");
    if(Buffer.byteLength(JSON.stringify(payload),"utf8")>16384)return fail(res,413,"Live signal is too large.");
    try{
      const access=await pool.query(
        `SELECT live.host_id FROM social_live_sessions live JOIN social_channels c ON c.id=live.channel_id
         WHERE live.id=$1 AND live.status='live' AND c.visibility='public'
           AND (live.host_id=$2 OR EXISTS(SELECT 1 FROM social_live_session_viewers v WHERE v.session_id=live.id AND v.user_id=$2 AND v.last_seen_at>NOW()-INTERVAL '90 seconds'))
           AND (live.host_id=$3 OR EXISTS(SELECT 1 FROM social_live_session_viewers v WHERE v.session_id=live.id AND v.user_id=$3 AND v.last_seen_at>NOW()-INTERVAL '90 seconds'))
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=$3) OR (b.blocker_id=$3 AND b.blocked_id=$2))`,
        [req.params.sessionId,userId(req),recipientId]
      );
      if(!access.rows.length)return fail(res,403,"Both participants must be active in this live room and not blocked.");
      const hostId=Number(access.rows[0].host_id);
      if(signalType==="offer"&&userId(req)!==hostId)return fail(res,403,"Only the live host can send an offer.");
      if(signalType==="answer"&&recipientId!==hostId)return fail(res,403,"A viewer must send the answer to the live host.");
      const inserted=await pool.query(
        "INSERT INTO social_live_session_signals(session_id,sender_id,recipient_id,signal_type,payload) VALUES($1,$2,$3,$4,$5::jsonb) RETURNING id,created_at",
        [req.params.sessionId,userId(req),recipientId,signalType,JSON.stringify(payload)]
      );
      return res.status(201).json({success:true,signal:inserted.rows[0]});
    }catch(error){return next(error);}
  });

  router.get("/live-sessions/:sessionId/signals",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    const afterId=req.query.afterId==null?0:Number(req.query.afterId);
    if(!Number.isSafeInteger(afterId)||afterId<0)return fail(res,400,"Invalid signal cursor.");
    try{
      const access=await pool.query(
        `SELECT live.host_id FROM social_live_sessions live JOIN social_channels c ON c.id=live.channel_id
         WHERE live.id=$1 AND live.status='live' AND c.visibility='public'
           AND (live.host_id=$2 OR EXISTS(SELECT 1 FROM social_live_session_viewers v WHERE v.session_id=live.id AND v.user_id=$2 AND v.last_seen_at>NOW()-INTERVAL '90 seconds'))`,
        [req.params.sessionId,userId(req)]
      );
      if(!access.rows.length)return fail(res,404,"Active live room membership not found.");
      const result=await pool.query(
        "SELECT id,sender_id,signal_type,payload,created_at FROM social_live_session_signals WHERE session_id=$1 AND recipient_id=$2 AND id>$3 ORDER BY id ASC LIMIT 100",
        [req.params.sessionId,userId(req),afterId]
      );
      return res.json({success:true,signals:result.rows});
    }catch(error){return next(error);}
  });

  router.get("/live-sessions/:sessionId/messages",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    const limit=Math.min(100,Math.max(1,Number.parseInt(req.query.limit,10)||30));
    const beforeId=validId(req.query.beforeId)?Number(req.query.beforeId):null;
    try{
      const access=await pool.query(
        `SELECT 1 FROM social_live_sessions live JOIN social_channels c ON c.id=live.channel_id
         WHERE live.id=$1 AND c.visibility='public' AND live.status IN ('live','ended')
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=live.host_id) OR (b.blocker_id=live.host_id AND b.blocked_id=$2))`,
        [req.params.sessionId,userId(req)]
      );
      if(!access.rows.length)return fail(res,404,"Live session not found.");
      const result=await pool.query("SELECT msg.id,msg.session_id,msg.author_id,msg.body,msg.created_at,COALESCE(profile.display_name,u.name) AS author_name FROM social_live_session_messages msg JOIN users u ON u.id=msg.author_id LEFT JOIN social_profiles profile ON profile.user_id=u.id WHERE msg.session_id=$1 AND ($2::bigint IS NULL OR msg.id<$2) ORDER BY msg.id DESC LIMIT $3",[req.params.sessionId,beforeId,limit]);
      return res.json({success:true,messages:result.rows,nextBeforeId:result.rows.length===limit?result.rows[result.rows.length-1].id:null});
    }catch(error){return next(error);}
  });

  router.post("/live-sessions/:sessionId/messages",async(req,res,next)=>{
    if(!validId(req.params.sessionId))return fail(res,400,"Invalid live session ID.");
    const body=String(req.body?.body||"").trim().slice(0,1000);
    if(!body)return fail(res,400,"Live chat message cannot be empty.");
    try{
      const result=await pool.query(
        `INSERT INTO social_live_session_messages(session_id,author_id,body)
         SELECT live.id,$2,$3 FROM social_live_sessions live JOIN social_channels c ON c.id=live.channel_id
         WHERE live.id=$1 AND live.status='live' AND c.visibility='public'
           AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=live.host_id) OR (b.blocker_id=live.host_id AND b.blocked_id=$2))
           AND (live.host_id=$2 OR EXISTS(SELECT 1 FROM social_live_session_viewers v WHERE v.session_id=live.id AND v.user_id=$2 AND v.last_seen_at>NOW()-INTERVAL '90 seconds'))
         RETURNING id,session_id,author_id,body,created_at`,
        [req.params.sessionId,userId(req),body]
      );
      if(!result.rows.length)return fail(res,403,"Join the live session before chatting.");
      return res.status(201).json({success:true,message:result.rows[0]});
    }catch(error){return next(error);}
  });

  router.post("/channels/:channelId/join", async (req,res,next) => {
    if(!validId(req.params.channelId))return fail(res,400,"Invalid channel ID.");
    try {
      const result=await pool.query(
        "INSERT INTO social_channel_members(channel_id,user_id,role) SELECT id,$2,'member' FROM social_channels WHERE id=$1 AND visibility='public' ON CONFLICT(channel_id,user_id) DO NOTHING RETURNING channel_id,user_id,role,joined_at",
        [req.params.channelId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Public channel not found or you are already a member.");
      return res.status(201).json({success:true,member:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.get("/channels/:channelId/members", async (req,res,next) => {
    if(!validId(req.params.channelId))return fail(res,400,"Invalid channel ID.");
    try {
      const access=await pool.query("SELECT 1 FROM social_channels c WHERE c.id=$1 AND (c.visibility='public' OR EXISTS(SELECT 1 FROM social_channel_members m WHERE m.channel_id=c.id AND m.user_id=$2))",[req.params.channelId,userId(req)]);
      if(!access.rows.length)return fail(res,404,"Channel not found.");
      const result=await pool.query("SELECT m.user_id,COALESCE(p.display_name,u.name) AS display_name,m.role,m.joined_at FROM social_channel_members m JOIN users u ON u.id=m.user_id LEFT JOIN social_profiles p ON p.user_id=u.id WHERE m.channel_id=$1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'moderator' THEN 1 ELSE 2 END,display_name",[req.params.channelId]);
      return res.json({success:true,members:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/channels/:channelId/members", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.body?.memberId))return fail(res,400,"Valid channel and user IDs are required.");
    const memberId=Number(req.body.memberId);
    try {
      const permission=await pool.query("SELECT 1 FROM social_channel_members WHERE channel_id=$1 AND user_id=$2 AND role IN ('owner','moderator')",[req.params.channelId,userId(req)]);
      if(!permission.rows.length)return fail(res,403,"Only channel owners or moderators can invite members.");
      const blocked=await pool.query("SELECT 1 FROM social_blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1) LIMIT 1",[userId(req),memberId]);
      if(blocked.rows.length)return fail(res,403,"This member cannot be added because a block exists.");
      const result=await pool.query("INSERT INTO social_channel_members(channel_id,user_id,role) SELECT $1,$2,'member' WHERE EXISTS(SELECT 1 FROM users WHERE id=$2) ON CONFLICT(channel_id,user_id) DO NOTHING RETURNING channel_id,user_id,role,joined_at",[req.params.channelId,memberId]);
      if(!result.rows.length)return fail(res,404,"User not found or already a channel member.");
      return res.status(201).json({success:true,member:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.patch("/channels/:channelId/members/:memberId/role", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.params.memberId))return fail(res,400,"Invalid channel or member ID.");
    const role=String(req.body?.role||"");
    if(!["moderator","member"].includes(role))return fail(res,400,"Role must be moderator or member.");
    try {
      const result=await pool.query("UPDATE social_channel_members target SET role=$4 WHERE target.channel_id=$1 AND target.user_id=$3 AND target.role<>'owner' AND EXISTS(SELECT 1 FROM social_channel_members actor WHERE actor.channel_id=$1 AND actor.user_id=$2 AND actor.role='owner') RETURNING target.user_id,target.role",[req.params.channelId,userId(req),req.params.memberId,role]);
      if(!result.rows.length)return fail(res,404,"Member not found or only the owner can change roles.");
      return res.json({success:true,member:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.delete("/channels/:channelId/members/:memberId", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.params.memberId))return fail(res,400,"Invalid channel or member ID.");
    try {
      const result=await pool.query("DELETE FROM social_channel_members target WHERE target.channel_id=$1 AND target.user_id=$3 AND target.role<>'owner' AND (target.user_id=$2 OR EXISTS(SELECT 1 FROM social_channel_members actor WHERE actor.channel_id=$1 AND actor.user_id=$2 AND (actor.role='owner' OR (actor.role='moderator' AND target.role='member')))) RETURNING target.user_id",[req.params.channelId,userId(req),req.params.memberId]);
      if(!result.rows.length)return fail(res,404,"Member not found or you do not have permission to remove them.");
      return res.json({success:true,removedUserId:Number(req.params.memberId)});
    } catch(error){return next(error);}
  });

  router.post("/channels/:channelId/transfer-ownership", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.body?.memberId))return fail(res,400,"Valid channel and member IDs are required.");
    const newOwner=Number(req.body.memberId),me=userId(req);
    if(newOwner===me)return fail(res,400,"Choose another channel member.");
    let client=null;
    try {
      client=typeof pool.connect==="function"?await pool.connect():null;
      const db=client||pool;if(client)await db.query("BEGIN");
      const owner=await db.query("SELECT 1 FROM social_channel_members WHERE channel_id=$1 AND user_id=$2 AND role='owner' FOR UPDATE",[req.params.channelId,me]);
      if(!owner.rows.length){if(client)await db.query("ROLLBACK");return fail(res,403,"Only the channel owner can transfer ownership.");}
      const target=await db.query("SELECT 1 FROM social_channel_members WHERE channel_id=$1 AND user_id=$2",[req.params.channelId,newOwner]);
      if(!target.rows.length){if(client)await db.query("ROLLBACK");return fail(res,404,"New owner must already be a channel member.");}
      await db.query("UPDATE social_channel_members SET role='moderator' WHERE channel_id=$1 AND user_id=$2",[req.params.channelId,me]);
      await db.query("UPDATE social_channel_members SET role='owner' WHERE channel_id=$1 AND user_id=$2",[req.params.channelId,newOwner]);
      await db.query("UPDATE social_channels SET owner_id=$2,updated_at=NOW() WHERE id=$1",[req.params.channelId,newOwner]);
      if(client)await db.query("COMMIT");
      return res.json({success:true,ownerId:newOwner});
    } catch(error){if(client){try{await client.query("ROLLBACK");}catch(e){}}return next(error);}
    finally{if(client)client.release();}
  });

  router.get("/channels/:channelId/posts", async (req,res,next) => {
    if(!validId(req.params.channelId))return fail(res,400,"Invalid channel ID.");
    try {
      const access=await pool.query("SELECT 1 FROM social_channels c WHERE c.id=$1 AND (c.visibility='public' OR EXISTS(SELECT 1 FROM social_channel_members m WHERE m.channel_id=c.id AND m.user_id=$2))",[req.params.channelId,userId(req)]);
      if(!access.rows.length)return fail(res,404,"Channel not found.");
      const result=await pool.query("SELECT p.id,p.channel_id,p.author_id,COALESCE(profile.display_name,u.name) AS author_name,p.body,p.created_at,p.edited_at,p.is_pinned,p.pinned_at,(SELECT COUNT(*)::int FROM social_channel_post_comments c WHERE c.post_id=p.id AND c.deleted_at IS NULL) AS comment_count,(SELECT COALESCE(jsonb_object_agg(r.reaction,r.total),'{}'::jsonb) FROM (SELECT reaction,COUNT(*)::int AS total FROM social_channel_post_reactions WHERE post_id=p.id GROUP BY reaction) r) AS reaction_counts,(SELECT reaction FROM social_channel_post_reactions WHERE post_id=p.id AND user_id=$2) AS my_reaction FROM social_channel_posts p JOIN users u ON u.id=p.author_id LEFT JOIN social_profiles profile ON profile.user_id=u.id WHERE p.channel_id=$1 ORDER BY p.is_pinned DESC,p.pinned_at DESC NULLS LAST,p.created_at DESC,p.id DESC LIMIT 100",[req.params.channelId,userId(req)]);
      return res.json({success:true,posts:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/channels/:channelId/posts", async (req,res,next) => {
    if(!validId(req.params.channelId))return fail(res,400,"Invalid channel ID.");
    const body=String(req.body?.body||"").trim().slice(0,5000);
    if(!body)return fail(res,400,"Channel post cannot be empty.");
    try {
      const member=await pool.query("SELECT 1 FROM social_channel_members WHERE channel_id=$1 AND user_id=$2",[req.params.channelId,userId(req)]);
      if(!member.rows.length)return fail(res,403,"Join the channel before posting.");
      const result=await pool.query("INSERT INTO social_channel_posts(channel_id,author_id,body) VALUES($1,$2,$3) RETURNING id,channel_id,author_id,body,created_at",[req.params.channelId,userId(req),body]);
      return res.status(201).json({success:true,post:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.get("/channels/:channelId/posts/:postId/comments", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.params.postId))return fail(res,400,"Invalid channel or post ID.");
    try {
      const access=await pool.query("SELECT 1 FROM social_channels c WHERE c.id=$1 AND (c.visibility='public' OR EXISTS(SELECT 1 FROM social_channel_members m WHERE m.channel_id=c.id AND m.user_id=$2))",[req.params.channelId,userId(req)]);
      if(!access.rows.length)return fail(res,404,"Channel not found.");
      const result=await pool.query("SELECT c.id,c.author_id,COALESCE(profile.display_name,u.name) AS author_name,c.body,c.created_at FROM social_channel_post_comments c JOIN social_channel_posts post ON post.id=c.post_id AND post.channel_id=$2 JOIN users u ON u.id=c.author_id LEFT JOIN social_profiles profile ON profile.user_id=u.id WHERE c.post_id=$1 AND c.deleted_at IS NULL ORDER BY c.created_at ASC LIMIT 200",[req.params.postId,req.params.channelId]);
      return res.json({success:true,comments:result.rows});
    } catch(error){return next(error);}
  });

  router.patch("/channels/:channelId/posts/:postId", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.params.postId))return fail(res,400,"Invalid channel or post ID.");
    const body=String(req.body?.body||"").trim().slice(0,5000);
    if(!body)return fail(res,400,"Post cannot be empty.");
    try{
      const result=await pool.query(
        "UPDATE social_channel_posts p SET body=$4,edited_at=NOW() WHERE p.id=$1 AND p.channel_id=$2 AND p.author_id=$3 RETURNING p.id,p.body,p.edited_at",
        [req.params.postId,req.params.channelId,userId(req),body]
      );
      if(!result.rows.length)return fail(res,404,"Post not found or you are not its author.");
      return res.json({success:true,post:result.rows[0]});
    }catch(error){return next(error);}
  });

  router.put("/channels/:channelId/posts/:postId/pin", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.params.postId))return fail(res,400,"Invalid channel or post ID.");
    const pinned=req.body?.pinned;
    if(typeof pinned!=="boolean")return fail(res,400,"Pinned must be true or false.");
    try{
      const permission=await pool.query("SELECT 1 FROM social_channel_members WHERE channel_id=$1 AND user_id=$2 AND role IN ('owner','moderator')",[req.params.channelId,userId(req)]);
      if(!permission.rows.length)return fail(res,403,"Only channel owners or moderators can pin posts.");
      const result=await pool.query(
        "UPDATE social_channel_posts SET is_pinned=$3,pinned_by=CASE WHEN $3 THEN $4 ELSE NULL END,pinned_at=CASE WHEN $3 THEN NOW() ELSE NULL END WHERE id=$1 AND channel_id=$2 RETURNING id,is_pinned,pinned_at",
        [req.params.postId,req.params.channelId,pinned,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Channel post not found.");
      return res.json({success:true,post:result.rows[0]});
    }catch(error){return next(error);}
  });

  router.post("/channels/:channelId/posts/:postId/comments", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.params.postId))return fail(res,400,"Invalid channel or post ID.");
    const body=String(req.body?.body||"").trim().slice(0,2000);
    if(!body)return fail(res,400,"Comment cannot be empty.");
    try {
      const member=await pool.query("SELECT 1 FROM social_channel_members WHERE channel_id=$1 AND user_id=$2",[req.params.channelId,userId(req)]);
      if(!member.rows.length)return fail(res,403,"Join the channel before commenting.");
      const result=await pool.query("INSERT INTO social_channel_post_comments(post_id,author_id,body) SELECT p.id,$3,$4 FROM social_channel_posts p WHERE p.id=$1 AND p.channel_id=$2 RETURNING id,post_id,author_id,body,created_at",[req.params.postId,req.params.channelId,userId(req),body]);
      if(!result.rows.length)return fail(res,404,"Channel post not found.");
      return res.status(201).json({success:true,comment:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.delete("/channels/:channelId/posts/:postId/comments/:commentId", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.params.postId)||!validId(req.params.commentId))return fail(res,400,"Invalid channel, post or comment ID.");
    try {
      const result=await pool.query("UPDATE social_channel_post_comments c SET deleted_at=NOW() WHERE c.id=$1 AND c.post_id=$2 AND c.deleted_at IS NULL AND EXISTS(SELECT 1 FROM social_channel_posts post WHERE post.id=c.post_id AND post.channel_id=$4) AND (c.author_id=$3 OR EXISTS(SELECT 1 FROM social_channel_members m WHERE m.channel_id=$4 AND m.user_id=$3 AND m.role IN ('owner','moderator'))) RETURNING c.id",[req.params.commentId,req.params.postId,userId(req),req.params.channelId]);
      if(!result.rows.length)return fail(res,404,"Comment not found or you do not have permission to remove it.");
      return res.json({success:true,deletedId:Number(result.rows[0].id)});
    } catch(error){return next(error);}
  });

  router.put("/channels/:channelId/posts/:postId/reaction", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.params.postId))return fail(res,400,"Invalid channel or post ID.");
    const reaction=req.body?.reaction==null?null:String(req.body.reaction);
    if(reaction!==null&&!["like","love","laugh","wow","sad","angry"].includes(reaction))return fail(res,400,"Unsupported reaction.");
    try {
      const member=await pool.query("SELECT 1 FROM social_channel_members WHERE channel_id=$1 AND user_id=$2",[req.params.channelId,userId(req)]);
      if(!member.rows.length)return fail(res,403,"Join the channel before reacting.");
      if(reaction===null){
        await pool.query("DELETE FROM social_channel_post_reactions r USING social_channel_posts p WHERE r.post_id=p.id AND p.id=$1 AND p.channel_id=$2 AND r.user_id=$3",[req.params.postId,req.params.channelId,userId(req)]);
      }else{
        const result=await pool.query("INSERT INTO social_channel_post_reactions(post_id,user_id,reaction) SELECT p.id,$3,$4 FROM social_channel_posts p WHERE p.id=$1 AND p.channel_id=$2 ON CONFLICT(post_id,user_id) DO UPDATE SET reaction=EXCLUDED.reaction,created_at=NOW() RETURNING reaction",[req.params.postId,req.params.channelId,userId(req),reaction]);
        if(!result.rows.length)return fail(res,404,"Channel post not found.");
      }
      return res.json({success:true,reaction});
    } catch(error){return next(error);}
  });

  router.delete("/channels/:channelId/posts/:postId", async (req,res,next) => {
    if(!validId(req.params.channelId)||!validId(req.params.postId))return fail(res,400,"Invalid channel or post ID.");
    try {
      const result=await pool.query("DELETE FROM social_channel_posts p WHERE p.id=$1 AND p.channel_id=$2 AND (p.author_id=$3 OR EXISTS(SELECT 1 FROM social_channel_members m WHERE m.channel_id=p.channel_id AND m.user_id=$3 AND m.role IN ('owner','moderator'))) RETURNING p.id",[req.params.postId,req.params.channelId,userId(req)]);
      if(!result.rows.length)return fail(res,404,"Post not found or you do not have permission to delete it.");
      return res.json({success:true,deletedId:Number(result.rows[0].id)});
    } catch(error){return next(error);}
  });

  router.get("/companies", async (req,res,next) => {
    try {
      const result=await pool.query("SELECT c.id,c.owner_id,c.name,c.description,c.website,c.location,c.created_at,(SELECT COUNT(*)::int FROM social_jobs j WHERE j.company_id=c.id AND j.status='open') AS open_jobs FROM social_companies c ORDER BY c.created_at DESC LIMIT 100");
      return res.json({success:true,companies:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/companies", async (req,res,next) => {
    const name=String(req.body?.name||"").trim().slice(0,120);
    const description=String(req.body?.description||"").trim().slice(0,3000);
    const website=String(req.body?.website||"").trim().slice(0,500);
    const location=String(req.body?.location||"").trim().slice(0,200);
    if(name.length<2)return fail(res,400,"Company name must contain at least two characters.");
    if(website&&!/^https?:[/][/]/i.test(website))return fail(res,400,"Company website must start with http:// or https://.");
    try {
      const result=await pool.query("INSERT INTO social_companies(owner_id,name,description,website,location) VALUES($1,$2,$3,$4,$5) RETURNING id,owner_id,name,description,website,location,created_at",[userId(req),name,description,website,location]);
      return res.status(201).json({success:true,company:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.get("/companies/:companyId/jobs", async (req,res,next) => {
    if(!validId(req.params.companyId))return fail(res,400,"Invalid company ID.");
    try {
      const result=await pool.query("SELECT j.id,j.company_id,j.title,j.description,j.location,j.employment_type,j.status,j.created_at,c.name AS company_name FROM social_jobs j JOIN social_companies c ON c.id=j.company_id WHERE j.company_id=$1 AND (j.status='open' OR c.owner_id=$2) ORDER BY j.created_at DESC LIMIT 100",[req.params.companyId,userId(req)]);
      return res.json({success:true,jobs:result.rows});
    } catch(error){return next(error);}
  });

  router.get("/jobs", async (req,res,next) => {
    const q=String(req.query.q||"").trim().slice(0,120);
    const location=String(req.query.location||"").trim().slice(0,120);
    try {
      const result=await pool.query("SELECT j.id,j.company_id,j.title,j.description,j.location,j.employment_type,j.created_at,c.name AS company_name FROM social_jobs j JOIN social_companies c ON c.id=j.company_id WHERE j.status='open' AND ($1='' OR j.title ILIKE '%'||$1||'%' OR j.description ILIKE '%'||$1||'%' OR c.name ILIKE '%'||$1||'%') AND ($2='' OR j.location ILIKE '%'||$2||'%') ORDER BY j.created_at DESC,j.id DESC LIMIT 100",[q,location]);
      return res.json({success:true,jobs:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/companies/:companyId/jobs", async (req,res,next) => {
    if(!validId(req.params.companyId))return fail(res,400,"Invalid company ID.");
    const title=String(req.body?.title||"").trim().slice(0,160);
    const description=String(req.body?.description||"").trim().slice(0,10000);
    const location=String(req.body?.location||"").trim().slice(0,200);
    const employmentType=String(req.body?.employmentType||"full-time");
    if(title.length<3||description.length<20)return fail(res,400,"A job title and description of at least 20 characters are required.");
    if(!["full-time","part-time","contract","internship","temporary"].includes(employmentType))return fail(res,400,"Unsupported employment type.");
    try {
      const result=await pool.query("INSERT INTO social_jobs(company_id,created_by,title,description,location,employment_type) SELECT c.id,$2,$3,$4,$5,$6 FROM social_companies c WHERE c.id=$1 AND c.owner_id=$2 RETURNING id,company_id,title,description,location,employment_type,status,created_at",[req.params.companyId,userId(req),title,description,location,employmentType]);
      if(!result.rows.length)return fail(res,404,"Company not found or you do not own it.");
      return res.status(201).json({success:true,job:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.post("/jobs/:jobId/applications", async (req,res,next) => {
    if(!validId(req.params.jobId))return fail(res,400,"Invalid job ID.");
    const coverNote=String(req.body?.coverNote||"").trim().slice(0,3000);
    try {
      const result=await pool.query("INSERT INTO social_job_applications(job_id,applicant_id,cover_note) SELECT j.id,$2,$3 FROM social_jobs j WHERE j.id=$1 AND j.status='open' AND j.created_by<>$2 ON CONFLICT(job_id,applicant_id) DO NOTHING RETURNING id,job_id,applicant_id,status,created_at",[req.params.jobId,userId(req),coverNote]);
      if(!result.rows.length)return fail(res,409,"Job is unavailable, owned by you, or you have already applied.");
      return res.status(201).json({success:true,application:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.get("/jobs/:jobId/applications", async (req,res,next) => {
    if(!validId(req.params.jobId))return fail(res,400,"Invalid job ID.");
    try {
      const result=await pool.query("SELECT a.id,a.job_id,a.applicant_id,a.cover_note,a.status,a.created_at FROM social_job_applications a JOIN social_jobs j ON j.id=a.job_id WHERE a.job_id=$1 AND j.created_by=$2 ORDER BY a.created_at DESC LIMIT 200",[req.params.jobId,userId(req)]);
      const ownsJob=await pool.query("SELECT 1 FROM social_jobs WHERE id=$1 AND created_by=$2",[req.params.jobId,userId(req)]);
      if(!ownsJob.rows.length)return fail(res,404,"Job not found or you do not own it.");
      return res.json({success:true,applications:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/short-videos/:postId/report", async (req,res,next) => {
    if(!validId(req.params.postId))return fail(res,400,"Invalid video post ID.");
    const reason=String(req.body?.reason||"");
    const details=String(req.body?.details||"").trim().slice(0,1000);
    const allowed=new Set(["spam","harassment","hate","violence","sexual_content","misinformation","copyright","other"]);
    if(!allowed.has(reason))return fail(res,400,"Choose a supported report reason.");
    try {
      const result=await pool.query(
        `INSERT INTO social_video_reports(post_id,reporter_id,reason,details)
         SELECT p.id,$2,$3,$4 FROM social_posts p
          WHERE p.id=$1 AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.media) asset WHERE asset->>'mimeType' LIKE 'video/%')
            AND (p.visibility='public' OR p.author_id=$2 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=p.author_id)))
            AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$2))
         ON CONFLICT(post_id,reporter_id) DO UPDATE SET reason=EXCLUDED.reason,details=EXCLUDED.details,status='open',updated_at=NOW()
         RETURNING id,post_id,reason,status,created_at`,
        [req.params.postId,userId(req),reason,details]
      );
      if(!result.rows.length)return fail(res,404,"Accessible video not found.");
      return res.status(201).json({success:true,report:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.get("/moderation/video-reports",requireModerator,async(req,res,next)=>{
    const status=String(req.query.status||"open");
    if(!["open","reviewing","resolved","dismissed","all"].includes(status))return fail(res,400,"Unsupported report status.");
    const limit=Math.max(1,Math.min(100,Number.parseInt(req.query.limit,10)||50));
    try{
      const result=await pool.query(
        `SELECT r.id,r.post_id,r.reporter_id,r.reason,r.details,r.status,r.created_at,r.updated_at,
                p.body AS video_caption,p.author_id AS creator_id,
                creator.name AS creator_name,reporter.name AS reporter_name,
                (SELECT COUNT(*)::int FROM social_video_reports all_reports WHERE all_reports.post_id=r.post_id) AS report_count
           FROM social_video_reports r
           JOIN social_posts p ON p.id=r.post_id
           LEFT JOIN users creator ON creator.id=p.author_id
           LEFT JOIN users reporter ON reporter.id=r.reporter_id
          WHERE ($1='all' OR r.status=$1)
          ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END,r.created_at DESC,r.id DESC
          LIMIT $2`,
        [status,limit]
      );
      return res.json({success:true,reports:result.rows});
    }catch(error){return next(error);}
  });

  router.patch("/moderation/video-reports/:reportId",requireModerator,async(req,res,next)=>{
    if(!validId(req.params.reportId))return fail(res,400,"A valid video report ID is required.");
    const status=String(req.body?.status||""),note=String(req.body?.moderatorNote||"").trim();
    if(!["reviewing","resolved","dismissed"].includes(status))return fail(res,400,"Unsupported moderation decision.");
    if(note.length>2000)return fail(res,400,"Moderator note is too long.");
    try{
      const result=await pool.query(
        `UPDATE social_video_reports
            SET status=$2,moderator_note=$3,reviewed_by=$4,updated_at=NOW()
          WHERE id=$1 AND status IN ('open','reviewing')
          RETURNING id,post_id,status,moderator_note,reviewed_by,updated_at`,
        [req.params.reportId,status,note,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Open video report not found or already closed.");
      return res.json({success:true,report:result.rows[0]});
    }catch(error){return next(error);}
  });

  router.get("/short-videos/creator-analytics", async (req,res,next) => {
    try {
      const ownerId=userId(req);
      const result=await pool.query(
        `SELECT p.id,p.body,p.created_at,
                COUNT(DISTINCT h.user_id)::int AS views,
                COALESCE(SUM(h.watched_seconds),0)::int AS watch_seconds,
                COALESCE((SELECT COUNT(*)::int FROM social_post_reactions r WHERE r.post_id=p.id),0) AS likes,
                COALESCE((SELECT COUNT(*)::int FROM social_post_comments c WHERE c.post_id=p.id),0) AS comments,
                CASE WHEN COUNT(h.user_id)=0 THEN 0
                     ELSE ROUND(AVG(CASE WHEN h.duration_seconds>0 THEN LEAST(100,(h.watched_seconds::numeric/h.duration_seconds)*100) ELSE 0 END))::int
                END AS average_completion_percent
           FROM social_posts p
           LEFT JOIN social_video_watch_history h ON h.post_id=p.id
          WHERE p.author_id=$1
            AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.media) asset WHERE asset->>'mimeType' LIKE 'video/%')
          GROUP BY p.id,p.body,p.created_at
          ORDER BY COUNT(DISTINCT h.user_id) DESC,p.id DESC
          LIMIT 50`,
        [ownerId]
      );
      const videos=result.rows||[];
      const summary=videos.reduce((acc,item)=>{
        acc.video_count++;
        acc.total_views+=Number(item.views||0);
        acc.total_watch_seconds+=Number(item.watch_seconds||0);
        acc.total_likes+=Number(item.likes||0);
        acc.total_comments+=Number(item.comments||0);
        return acc;
      },{video_count:0,total_views:0,total_watch_seconds:0,total_likes:0,total_comments:0});
      summary.average_completion_percent=videos.length?Math.round(videos.reduce((sum,item)=>sum+Number(item.average_completion_percent||0),0)/videos.length):0;
      return res.json({success:true,summary,videos});
    } catch(error){return next(error);}
  });

  router.get("/short-videos/watch-history", async (req,res,next) => {
    const limit=Math.min(100,Math.max(1,Number.parseInt(req.query.limit,10)||30));
    try {
      const result=await pool.query(
        `SELECT h.post_id,h.watched_seconds,h.duration_seconds,h.completed,h.last_watched_at,
                p.body,p.media,p.created_at,COALESCE(profile.display_name,u.name) AS author_name
           FROM social_video_watch_history h JOIN social_posts p ON p.id=h.post_id
           JOIN users u ON u.id=p.author_id LEFT JOIN social_profiles profile ON profile.user_id=u.id
          WHERE h.user_id=$1
            AND (p.visibility='public' OR p.author_id=$1 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=p.author_id)))
            AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.media) asset WHERE asset->>'mimeType' LIKE 'video/%')
            AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$1))
          ORDER BY h.last_watched_at DESC LIMIT $2`,
        [userId(req),limit]
      );
      return res.json({success:true,history:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/short-videos/:postId/watch", async (req,res,next) => {
    if(!validId(req.params.postId))return fail(res,400,"Invalid video post ID.");
    const watched=Number(req.body?.watchedSeconds),duration=Number(req.body?.durationSeconds);
    if(!Number.isInteger(watched)||watched<0||watched>86400||!Number.isInteger(duration)||duration<0||duration>86400)return fail(res,400,"Watch progress must use valid whole seconds.");
    try {
      const result=await pool.query(
        `INSERT INTO social_video_watch_history(user_id,post_id,watched_seconds,duration_seconds,completed)
         SELECT $1,p.id,LEAST($3,$4),$4,($4>0 AND $3>=$4*0.9)
           FROM social_posts p WHERE p.id=$2
             AND (p.visibility='public' OR p.author_id=$1 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$1 AND f.followed_id=p.author_id)))
             AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.media) asset WHERE asset->>'mimeType' LIKE 'video/%')
             AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$1 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$1))
         ON CONFLICT(user_id,post_id) DO UPDATE SET watched_seconds=GREATEST(social_video_watch_history.watched_seconds,EXCLUDED.watched_seconds),duration_seconds=GREATEST(social_video_watch_history.duration_seconds,EXCLUDED.duration_seconds),completed=social_video_watch_history.completed OR EXCLUDED.completed,last_watched_at=NOW()
         RETURNING post_id,watched_seconds,duration_seconds,completed,last_watched_at`,
        [userId(req),req.params.postId,watched,duration]
      );
      if(!result.rows.length)return fail(res,404,"Accessible video not found.");
      return res.json({success:true,history:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.get("/video-playlists", async (req,res,next) => {
    try {
      const result=await pool.query(
        "SELECT p.id,p.owner_id,p.name,p.description,p.visibility,p.created_at,p.updated_at,(SELECT COUNT(*)::int FROM social_video_playlist_items i WHERE i.playlist_id=p.id) AS video_count FROM social_video_playlists p WHERE p.owner_id=$1 OR p.visibility='public' ORDER BY (p.owner_id=$1) DESC,p.updated_at DESC LIMIT 100",
        [userId(req)]
      );
      return res.json({success:true,playlists:result.rows});
    } catch(error){return next(error);}
  });

  router.post("/video-playlists", async (req,res,next) => {
    const name=String(req.body?.name||"").trim().slice(0,100);
    const description=String(req.body?.description||"").trim().slice(0,500);
    const visibility=String(req.body?.visibility||"private");
    if(name.length<2)return fail(res,400,"Playlist name must contain at least two characters.");
    if(!["public","private"].includes(visibility))return fail(res,400,"Playlist visibility must be public or private.");
    try {
      const result=await pool.query(
        "INSERT INTO social_video_playlists(owner_id,name,description,visibility) VALUES($1,$2,$3,$4) RETURNING id,owner_id,name,description,visibility,created_at,updated_at",
        [userId(req),name,description,visibility]
      );
      return res.status(201).json({success:true,playlist:{...result.rows[0],video_count:0}});
    } catch(error){return next(error);}
  });

  router.get("/video-playlists/:playlistId", async (req,res,next) => {
    if(!validId(req.params.playlistId))return fail(res,400,"Invalid playlist ID.");
    try {
      const result=await pool.query(
        "SELECT p.id,p.owner_id,p.name,p.description,p.visibility,p.created_at,p.updated_at FROM social_video_playlists p WHERE p.id=$1 AND (p.owner_id=$2 OR p.visibility='public')",
        [req.params.playlistId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Playlist not found.");
      const videos=await pool.query(
        `SELECT p.id,p.author_id,p.body,p.media,p.created_at,COALESCE(profile.display_name,u.name) AS author_name,i.created_at AS added_at
           FROM social_video_playlist_items i JOIN social_posts p ON p.id=i.post_id
           JOIN users u ON u.id=p.author_id LEFT JOIN social_profiles profile ON profile.user_id=u.id
          WHERE i.playlist_id=$1
            AND (p.visibility='public' OR p.author_id=$2 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$2 AND f.followed_id=p.author_id)))
            AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.media) asset WHERE asset->>'mimeType' LIKE 'video/%')
            AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$2 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$2))
          ORDER BY i.created_at DESC LIMIT 200`,
        [req.params.playlistId,userId(req)]
      );
      return res.json({success:true,playlist:result.rows[0],videos:videos.rows});
    } catch(error){return next(error);}
  });

  router.post("/video-playlists/:playlistId/items", async (req,res,next) => {
    if(!validId(req.params.playlistId)||!validId(req.body?.postId))return fail(res,400,"Valid playlist and video post IDs are required.");
    try {
      const result=await pool.query(
        `INSERT INTO social_video_playlist_items(playlist_id,post_id,added_by)
         SELECT pl.id,p.id,$3 FROM social_video_playlists pl JOIN social_posts p ON p.id=$2
          WHERE pl.id=$1 AND pl.owner_id=$3
            AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.media) asset WHERE asset->>'mimeType' LIKE 'video/%')
            AND (p.visibility='public' OR p.author_id=$3 OR (p.visibility='friends' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower_id=$3 AND f.followed_id=p.author_id)))
            AND NOT EXISTS(SELECT 1 FROM social_blocks b WHERE (b.blocker_id=$3 AND b.blocked_id=p.author_id) OR (b.blocker_id=p.author_id AND b.blocked_id=$3))
         ON CONFLICT(playlist_id,post_id) DO NOTHING RETURNING playlist_id,post_id,added_by,created_at`,
        [req.params.playlistId,req.body.postId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Playlist or accessible video not found, or video is already included.");
      await pool.query("UPDATE social_video_playlists SET updated_at=NOW() WHERE id=$1",[req.params.playlistId]);
      return res.status(201).json({success:true,item:result.rows[0]});
    } catch(error){return next(error);}
  });

  router.delete("/video-playlists/:playlistId/items/:postId", async (req,res,next) => {
    if(!validId(req.params.playlistId)||!validId(req.params.postId))return fail(res,400,"Invalid playlist or video ID.");
    try {
      const result=await pool.query(
        "DELETE FROM social_video_playlist_items i USING social_video_playlists pl WHERE i.playlist_id=pl.id AND pl.id=$1 AND i.post_id=$2 AND pl.owner_id=$3 RETURNING i.post_id",
        [req.params.playlistId,req.params.postId,userId(req)]
      );
      if(!result.rows.length)return fail(res,404,"Playlist item not found or you do not own this playlist.");
      await pool.query("UPDATE social_video_playlists SET updated_at=NOW() WHERE id=$1",[req.params.playlistId]);
      return res.json({success:true,removedPostId:Number(result.rows[0].post_id)});
    } catch(error){return next(error);}
  });

  return router;
}

module.exports = { createSocialRouter, ensureSocialSchema };
