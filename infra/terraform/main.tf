locals {
  prefix = "${var.project_name}-${var.environment}"
  tags = {
    project     = var.project_name
    environment = var.environment
    managed_by  = "terraform"
    cost_tier   = "near-zero-poc"
  }
}

data "azurerm_resource_group" "main" {
  name = var.resource_group_name
}

# --- Observability (hard daily cap to keep cost near $0) ---

resource "azurerm_log_analytics_workspace" "main" {
  name                = "log-${local.prefix}"
  location            = data.azurerm_resource_group.main.location
  resource_group_name = data.azurerm_resource_group.main.name
  sku                 = "PerGB2018"
  retention_in_days   = 30
  daily_quota_gb      = 0.1
  tags                = local.tags
}

resource "azurerm_application_insights" "main" {
  name                = "appi-${local.prefix}"
  location            = data.azurerm_resource_group.main.location
  resource_group_name = data.azurerm_resource_group.main.name
  workspace_id        = azurerm_log_analytics_workspace.main.id
  application_type    = "Node.JS"
  daily_data_cap_in_gb = 0.1
  tags                = local.tags
}

# --- Persistence: Azure Cosmos DB for NoSQL Free Tier (ADR-02b) ---
# 1,000 RU/s + 25 GB free permanently per subscription; hard-capped at 1,000 RU/s.

resource "azurerm_cosmosdb_account" "main" {
  name                          = var.cosmos_account_name
  location                      = data.azurerm_resource_group.main.location
  resource_group_name           = data.azurerm_resource_group.main.name
  offer_type                    = "Standard"
  kind                          = "GlobalDocumentDB"
  free_tier_enabled             = true
  local_authentication_disabled = false

  consistency_policy {
    consistency_level = "Session"
  }

  geo_location {
    location          = data.azurerm_resource_group.main.location
    failover_priority = 0
  }

  capacity {
    total_throughput_limit = 1000
  }

  tags = local.tags
}

resource "azurerm_cosmosdb_sql_database" "core" {
  name                = "carecore"
  resource_group_name = data.azurerm_resource_group.main.name
  account_name        = azurerm_cosmosdb_account.main.name
  throughput          = 1000
}

resource "azurerm_cosmosdb_sql_container" "tenants" {
  name                = "tenants"
  resource_group_name = data.azurerm_resource_group.main.name
  account_name        = azurerm_cosmosdb_account.main.name
  database_name       = azurerm_cosmosdb_sql_database.core.name
  partition_key_paths = ["/id"]
}

resource "azurerm_cosmosdb_sql_container" "service_requests" {
  name                = "service_requests"
  resource_group_name = data.azurerm_resource_group.main.name
  account_name        = azurerm_cosmosdb_account.main.name
  database_name       = azurerm_cosmosdb_sql_database.core.name
  partition_key_paths = ["/tenantId"]
  default_ttl         = -1
}

resource "azurerm_cosmosdb_sql_container" "conversations" {
  name                = "conversations"
  resource_group_name = data.azurerm_resource_group.main.name
  account_name        = azurerm_cosmosdb_account.main.name
  database_name       = azurerm_cosmosdb_sql_database.core.name
  partition_key_paths = ["/tenantId"]
  default_ttl         = -1
}

resource "azurerm_cosmosdb_sql_container" "knowledge_docs" {
  name                = "knowledge_docs"
  resource_group_name = data.azurerm_resource_group.main.name
  account_name        = azurerm_cosmosdb_account.main.name
  database_name       = azurerm_cosmosdb_sql_database.core.name
  partition_key_paths = ["/tenantId"]
}

resource "azurerm_cosmosdb_sql_container" "rate_limits" {
  name                = "rate_limits"
  resource_group_name = data.azurerm_resource_group.main.name
  account_name        = azurerm_cosmosdb_account.main.name
  database_name       = azurerm_cosmosdb_sql_database.core.name
  partition_key_paths = ["/bucketKey"]
  default_ttl         = -1
}

resource "azurerm_cosmosdb_sql_container" "audit_logs" {
  name                = "audit_logs"
  resource_group_name = data.azurerm_resource_group.main.name
  account_name        = azurerm_cosmosdb_account.main.name
  database_name       = azurerm_cosmosdb_sql_database.core.name
  partition_key_paths = ["/tenantId"]
  default_ttl         = -1
}

# --- Compute: Azure Container Apps (Consumption, scale-to-zero) ---

resource "azurerm_container_app_environment" "main" {
  name                       = "cae-${local.prefix}"
  location                   = data.azurerm_resource_group.main.location
  resource_group_name        = data.azurerm_resource_group.main.name
  log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id
  tags                       = local.tags
}

resource "azurerm_container_app" "api" {
  name                         = "ca-${local.prefix}-api"
  container_app_environment_id = azurerm_container_app_environment.main.id
  resource_group_name          = data.azurerm_resource_group.main.name
  revision_mode                = "Single"
  tags                         = local.tags

  identity {
    type = "SystemAssigned"
  }

  template {
    min_replicas = 0
    max_replicas = 2

    container {
      name   = "care-core-api"
      image  = var.container_image
      cpu    = 0.25
      memory = "0.5Gi"

      env {
        name  = "COSMOS_ENDPOINT"
        value = azurerm_cosmosdb_account.main.endpoint
      }
      env {
        name  = "COSMOS_DATABASE"
        value = azurerm_cosmosdb_sql_database.core.name
      }
      env {
        name  = "NOTIFICATION_MODE"
        value = "log_only"
      }
    }
  }

  ingress {
    external_enabled = true
    target_port      = 8080
    transport        = "auto"

    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }
}

# Grant Container App Managed Identity data-plane access to Cosmos DB (no master keys)
resource "azurerm_cosmosdb_sql_role_assignment" "api_data_contributor" {
  resource_group_name = data.azurerm_resource_group.main.name
  account_name        = azurerm_cosmosdb_account.main.name
  role_definition_id  = "${azurerm_cosmosdb_account.main.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002"
  principal_id        = azurerm_container_app.api.identity[0].principal_id
  scope               = azurerm_cosmosdb_account.main.id
}

# --- Cost Guardrail: Monthly Budget Alert ---

resource "azurerm_consumption_budget_resource_group" "poc" {
  count             = length(var.budget_alert_emails) > 0 ? 1 : 0
  name              = "budget-${local.prefix}"
  resource_group_id = data.azurerm_resource_group.main.id
  amount            = var.monthly_budget_usd
  time_grain        = "Monthly"

  time_period {
    start_date = var.budget_start_date
  }

  notification {
    enabled        = true
    threshold      = 70
    operator       = "GreaterThanOrEqualTo"
    contact_emails = var.budget_alert_emails
  }

  notification {
    enabled        = true
    threshold      = 100
    operator       = "GreaterThanOrEqualTo"
    contact_emails = var.budget_alert_emails
  }
}
