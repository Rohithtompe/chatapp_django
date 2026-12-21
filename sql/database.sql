-- ChatApp schema + seed data (MySQL 8 / MariaDB)
CREATE DATABASE IF NOT EXISTS chatappstatus CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE chatappstatus;

SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS status_views, statuses, message_deletions, typing_status, message_reads, messages, chat_members, chats, users;
SET FOREIGN_KEY_CHECKS = 1;

CREATE TABLE users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  email VARCHAR(100) NOT NULL UNIQUE,
  password VARCHAR(255) NOT NULL,
  full_name VARCHAR(100) NOT NULL,
  phone_number VARCHAR(16) NOT NULL DEFAULT '',
  avatar VARCHAR(255) DEFAULT NULL,
  about VARCHAR(255) DEFAULT 'Hey there! I am using ChatApp',
  is_online TINYINT DEFAULT 0,
  last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE chats (
  id INT AUTO_INCREMENT PRIMARY KEY,
  type ENUM('private','group') NOT NULL,
  name VARCHAR(100) DEFAULT NULL,
  avatar VARCHAR(255) DEFAULT NULL,
  created_by INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE chat_members (
  id INT AUTO_INCREMENT PRIMARY KEY,
  chat_id INT NOT NULL,
  user_id INT NOT NULL,
  is_admin TINYINT DEFAULT 0,
  joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_chat_user (chat_id, user_id),
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  chat_id INT NOT NULL,
  sender_id INT NOT NULL,
  message_type ENUM('text','image','document') DEFAULT 'text',
  message TEXT NULL,
  file_path VARCHAR(255) NULL,
  file_name VARCHAR(255) NULL,
  file_size INT NULL,
  reply_to_id INT NULL,
  is_edited TINYINT DEFAULT 0,
  deleted_for_all TINYINT DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_chat_id (chat_id, id),
  INDEX idx_sender_time (sender_id, created_at),
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
  FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (reply_to_id) REFERENCES messages(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE message_reads (
  id INT AUTO_INCREMENT PRIMARY KEY,
  message_id INT NOT NULL,
  user_id INT NOT NULL,
  read_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_msg_user (message_id, user_id),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE typing_status (
  id INT AUTO_INCREMENT PRIMARY KEY,
  chat_id INT NOT NULL,
  user_id INT NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_typing (chat_id, user_id),
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE message_deletions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  message_id INT NOT NULL,
  user_id INT NOT NULL,
  UNIQUE KEY uq_del (message_id, user_id),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Status (24-hour stories)
CREATE TABLE statuses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  type ENUM('text','image') NOT NULL DEFAULT 'text',
  content TEXT NULL,
  bg_color VARCHAR(7) DEFAULT '#075E54',
  file_path VARCHAR(255) NULL,
  caption VARCHAR(200) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_user_time (user_id, created_at),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE status_views (
  id INT AUTO_INCREMENT PRIMARY KEY,
  status_id INT NOT NULL,
  user_id INT NOT NULL,
  viewed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_status_viewer (status_id, user_id),
  FOREIGN KEY (status_id) REFERENCES statuses(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Seed users: alice / bob / charlie, password = password123 (bcrypt)
INSERT INTO users (username, email, password, full_name, about) VALUES
('alice',   'alice@example.com',   '$2b$12$vUFvMa/nSdLQhULMOd0vPuo3NACbgsq5.PyOJr6AEfJsZiGnduNTi', 'Alice Johnson',  'Hey there! I am using ChatApp'),
('bob',     'bob@example.com',     '$2b$12$vUFvMa/nSdLQhULMOd0vPuo3NACbgsq5.PyOJr6AEfJsZiGnduNTi', 'Bob Smith',      'Busy building things'),
('charlie', 'charlie@example.com', '$2b$12$vUFvMa/nSdLQhULMOd0vPuo3NACbgsq5.PyOJr6AEfJsZiGnduNTi', 'Charlie Brown',  'Coffee first, chat later');
