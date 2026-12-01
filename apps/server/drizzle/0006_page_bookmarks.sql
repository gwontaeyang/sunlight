CREATE TABLE `page_bookmarks` (
	`paperId` text NOT NULL,
	`page` integer NOT NULL,
	`name` text NOT NULL,
	PRIMARY KEY(`paperId`, `page`),
	FOREIGN KEY (`paperId`) REFERENCES `papers`(`id`) ON UPDATE no action ON DELETE cascade
);
