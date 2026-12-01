CREATE TABLE `paper_relations` (
	`id` text PRIMARY KEY NOT NULL,
	`sourcePaperId` text NOT NULL,
	`targetPaperId` text NOT NULL,
	`stance` text NOT NULL,
	`note` text NOT NULL,
	`sourcePage` integer,
	`targetPage` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`sourcePaperId`) REFERENCES `papers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`targetPaperId`) REFERENCES `papers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `paper_relations_source_idx` ON `paper_relations` (`sourcePaperId`);--> statement-breakpoint
CREATE INDEX `paper_relations_target_idx` ON `paper_relations` (`targetPaperId`);