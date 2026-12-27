-- Synthetic schema, no row data or connection details.
SET QUOTED_IDENTIFIER ON;
GO
CREATE SCHEMA [Sales.Data] AUTHORIZATION [owner];
GO
CREATE TABLE [Sales.Data].[Account]]Ledger] (
    [Tenant ID] int NOT NULL,
    [Account.ID] bigint IDENTITY(100, 2) NOT NULL,
    [Display Name] nvarchar(120) NULL DEFAULT (N'comma, semicolon; and ''quote'''),
    CONSTRAINT [PK Account] PRIMARY KEY CLUSTERED ([Tenant ID], [Account.ID])
);
GO
CREATE TABLE [Sales.Data]."Order" (
    [Tenant ID] int NOT NULL,
    [Account.ID] bigint NULL,
    [Sequence] int NOT NULL,
    [Amount] decimal(12,2) NOT NULL DEFAULT (0),
    CONSTRAINT [PK Order] PRIMARY KEY ([Tenant ID], [Sequence])
);
ALTER TABLE [Sales.Data]."Order" ADD CONSTRAINT [FK Order Account]
    FOREIGN KEY ([Tenant ID], [Account.ID])
    REFERENCES [Sales.Data].[Account]]Ledger] ([Tenant ID], [Account.ID])
    ON DELETE NO ACTION ON UPDATE CASCADE;
CREATE NONCLUSTERED INDEX [IX Order Account]
    ON [Sales.Data]."Order" ([Tenant ID] ASC, [Account.ID] DESC)
    INCLUDE ([Amount]);
GO
