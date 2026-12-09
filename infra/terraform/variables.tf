variable "subscription_id" {
  description = "Azure subscription ID for the PoC (e.g. workshop subscription)"
  type        = string
}

variable "location" {
  description = "Azure region (centralus co-located with existing Static Web Apps near Chicago)"
  type        = string
  default     = "centralus"
}

variable "environment" {
  description = "Deployment environment label"
  type        = string
  default     = "poc"
}

variable "project_name" {
  description = "Base name for Azure resources"
  type        = string
  default     = "carecore"
}

variable "cosmos_account_name" {
  description = "Globally unique name for the Cosmos DB account (lowercase alphanumeric and hyphens)"
  type        = string
}

variable "resource_group_name" {
  description = "Existing Azure Resource Group name created for the PoC"
  type        = string
  default     = "rg-carecore-poc"
}

variable "container_image" {
  description = "Container image for Azure Container Apps (published free to GHCR)"
  type        = string
  default     = "ghcr.io/jaiborojas-cloud/care-core:latest"
}

variable "monthly_budget_usd" {
  description = "Monthly USD budget alert threshold for the PoC resource group"
  type        = number
  default     = 5
}

variable "budget_alert_emails" {
  description = "Email addresses to receive Azure Cost Management budget alerts (leave empty to skip budget resource)"
  type        = list(string)
  default     = []
}

variable "budget_start_date" {
  description = "First day of the month for the budget start date (YYYY-MM-01T00:00:00Z)"
  type        = string
  default     = "2026-12-01T00:00:00Z"
}
