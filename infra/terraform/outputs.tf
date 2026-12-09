output "resource_group_name" {
  value = data.azurerm_resource_group.main.name
}

output "cosmos_endpoint" {
  value = azurerm_cosmosdb_account.main.endpoint
}

output "container_app_fqdn" {
  value = azurerm_container_app.api.ingress[0].fqdn
}

output "container_app_principal_id" {
  value = azurerm_container_app.api.identity[0].principal_id
}
