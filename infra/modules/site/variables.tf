variable "project" {
  description = "Name prefix for resources."
  type        = string
}

variable "domain_name" {
  description = "Apex domain. The site is served at www.<domain_name>; the apex redirects there."
  type        = string
}

variable "api_domain" {
  description = "execute-api hostname of the auth API, the origin for /api/*."
  type        = string
}

variable "api_origin_secret" {
  description = "Value of the X-Origin-Verify header CloudFront sends to the auth API."
  type        = string
  sensitive   = true
}

variable "roles_key_group_id" {
  description = "CloudFront key group whose signed cookies unlock /roles/*."
  type        = string
}

variable "face_function_arn" {
  description = "Viewer-request function that serves a random face at /img/henry-ashton.jpg."
  type        = string
}

variable "ja4_service_origin" {
  description = "Origin of the JA4 fingerprint service, allowed in the CSP's connect-src."
  type        = string

  validation {
    condition     = can(regex("^https://[a-z0-9.-]+$", var.ja4_service_origin))
    error_message = "Must be an https origin with no path, e.g. https://ja4.example.com."
  }
}
